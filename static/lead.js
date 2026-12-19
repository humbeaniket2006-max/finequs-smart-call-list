// The lead workspace: facts, history, logging a call, and the AI review step.

let currentLead = null; // the open lead
let lastLeadId = null; // what the "Lead" tab goes back to
let place = null; // where the open lead was in the queue when the caller started on it
let callSaved = false; // true once a call is saved for the open lead
let loadNumber = 0; // goes up whenever newer data is shown, so a slow, older answer is ignored
let reviewCall = null; // the call being reviewed
let aiValues = null; // the suggestion shown in the review form, to point out what the caller changed
const failedSaves = new Set(); // leads whose last save failed, to confirm when a retry works
const REVIEW_FIELDS = { // input id -> name used by the API, without its ai_ or final_ prefix
  "final-summary": "summary",
  "final-interest": "interest",
  "final-next-action": "next_action",
  "final-next-date": "next_date",
};
const SAVE_BUTTONS = ["save-call", "save-next", "save-review"];
const FIELD_LABELS = { summary: "Summary", interest: "Interest", next_action: "Next action", next_date: "Next date" };

// The message to show for a 4xx answer. The server explains what to fix in `detail`.
async function errorDetail(res) {
  const body = await res.json().catch(() => ({}));
  return body.detail || "Something is not valid. Check the form.";
}

function showValue(field, value) {
  if (field === "interest") return INTERESTS[value];
  return field === "next_date" ? formatDate(value) : value;
}

// ---------- drafts ----------
// Every keystroke is stored in this browser until the server confirms the save.

const draftKey = (leadId) => `draft:${leadId}`;

function readDraft(leadId) {
  try {
    return JSON.parse(localStorage.getItem(draftKey(leadId)));
  } catch {
    return null;
  }
}

function writeDraft(leadId, draft) {
  try {
    localStorage.setItem(draftKey(leadId), JSON.stringify(draft));
  } catch {
    $("draft-notice").textContent = "This browser cannot keep drafts. Save before leaving the page.";
  }
}

// While one button is saving, all of them and the call form are off. That stops a double click, and
// edits that would miss the save. Call with null when done.
function setSaving(button) {
  for (const id of SAVE_BUTTONS) {
    setBusy($(id));
    $(id).disabled = Boolean(button) || currentLead.opted_out;
  }
  if (button) setBusy(button, "Saving…");
  $("log-fields").disabled = Boolean(button) || currentLead.opted_out;
}

// Shows which leads have an unsaved draft, in the queue and on the open lead.
function updateDraftMarks() {
  for (const mark of document.querySelectorAll("[data-draft]")) mark.hidden = !readDraft(mark.dataset.draft);
  $("lead-draft").hidden = !currentLead || !readDraft(currentLead.id);
}

// Reads the form into the stored draft. The request id is made once per draft and kept, so the
// server can tell a retry from a new call.
function saveDraft() {
  const draft = {
    outcome: document.querySelector("input[name=outcome]:checked")?.value || null,
    notes: $("notes").value,
    follow_up_at: $("follow-up").value,
    client_request_id: readDraft(currentLead.id)?.client_request_id || crypto.randomUUID(),
  };
  writeDraft(currentLead.id, draft);
  updateDraftMarks();
  return draft;
}

function showDraft(draft) {
  $("log-form").reset();
  $("save-error").textContent = "";
  setSaving(null);
  $("draft-notice").textContent = draft ? "Draft restored" : "";
  if (draft) {
    const radio = document.querySelector(`input[name=outcome][value="${draft.outcome}"]`);
    if (radio) radio.checked = true;
    $("notes").value = draft.notes;
    $("follow-up").value = draft.follow_up_at;
  }
  toggleFollowUp();
  updateDraftMarks();
}

// The call-back time is shown, and required, only for "Call back".
function toggleFollowUp() {
  const needed = document.querySelector("input[name=outcome]:checked")?.value === "call_back";
  $("follow-up-row").hidden = !needed;
  $("follow-up").required = needed;
  $("follow-up").min = needed ? istInputValue(new Date()) : "";
}

// ---------- showing a lead ----------

// Shows one of the three parts of the lead view: skeleton, message, or the lead itself.
function showLeadPart(id, message) {
  for (const part of ["lead-skeleton", "lead-empty", "lead-content"]) $(part).hidden = part !== id;
  $("lead-empty").textContent = message || "";
}

// Where the open lead sits in the queue, and why. Runs again whenever the queue is reloaded.
function renderPlace() {
  if (!currentLead) return;
  const queued = queueItems.find((item) => item.id === currentLead.id);
  const excluded = excludedItems.find((item) => item.id === currentLead.id);
  // After a save the lead moves in the queue, but the caller is still on the one they started.
  if (!callSaved) place = queued && { rank: queued.rank, total: queueItems.length, tier: TIERS[queued.tier] };

  $("session").hidden = !place;
  if (place) {
    $("session-text").replaceChildren(el("strong", "", `Lead ${place.rank} of ${place.total}`),
      ` · ${callSaved ? "Call saved" : place.tier}`);
  }
  $("crumb").replaceChildren(el("span", "muted", place ? "Call next > " : "All leads > "),
    el("strong", "", currentLead.name + (place ? ` (#${place.rank})` : "")));
  $("why").hidden = callSaved || (!queued && !excluded);
  const waiting = queued?.tier === COOLING_DOWN;
  $("why-title").textContent = !queued ? "Not in queue" : waiting ? "Wait before calling" : "Why call now";
  $("why-text").textContent = queued ? queued.reason + extraTime(queued) : excluded?.reason;
  $("why-text").className = queued ? `reason tier-${queued.tier}` : "";
}

// The saved review. Where the AI suggested something else, that is struck through beside it.
function reviewLines(call) {
  const hasAi = call.ai_status === "ok" || call.ai_status === "mock";
  const lines = Object.entries(FIELD_LABELS).map(([field, label]) => {
    const final = call[`final_${field}`];
    const ai = hasAi ? call[`ai_${field}`] : null;
    if (!final && !ai) return "";
    const value = el("dd", "", null, el("span", "", final ? showValue(field, final) : "Not set"));
    if (ai && ai !== final) {
      // Mock summaries already start with "MOCK AI", so do not say it twice.
      const by = call.ai_status === "mock" && !ai.startsWith("MOCK AI") ? "MOCK AI" : "AI";
      value.append(" ", el("s", "", `${by} suggested ${showValue(field, ai)}`));
    }
    return el("div", "", null, el("dt", "", label), value);
  });
  return el("dl", "review-lines", null, ...lines);
}

function isReviewed(call) {
  return Object.values(REVIEW_FIELDS).some((field) => call[`final_${field}`]);
}

function callHeading(call) {
  return el("div", "call-head", null,
    el("strong", "", OUTCOMES[call.outcome]), el("span", "muted", formatAgo(call.created_at)));
}

function historyEntry(call, isNewest) {
  const entry = el("li", call.outcome, null, callHeading(call)); // the class colours the dot
  if (call.notes) entry.append(el("p", "notes", call.notes));
  if (call.follow_up_at) entry.append(el("p", "muted", `Call back agreed for ${formatTime(call.follow_up_at)}`));
  if (call.ai_status === "failed") entry.append(el("span", "badge failed", "AI failed"));
  if (isReviewed(call)) entry.append(reviewLines(call));
  // Only the newest call: reviewing an old one would overwrite the lead with outdated plans.
  if (isNewest && !currentLead.opted_out) {
    const button = el("button", "secondary", isReviewed(call) ? "Edit review" : "Review this call");
    button.type = "button";
    button.addEventListener("click", () => openReview(call));
    entry.append(button);
  }
  return entry;
}

// Draws the facts and history. Never touches the forms, so a refresh cannot wipe typed notes.
// A lead from the list has no call_logs yet, so its history shows as loading.
function renderLead(lead) {
  currentLead = lead;
  lastLeadId = lead.id;
  $("lead-name").textContent = lead.name;
  const facts = [
    ["Phone", lead.phone_masked, "strong"],
    ["Amount", formatAmount(lead.loan_amount_inr), "strong"],
    ["Source", SOURCES[lead.source]],
    ["Status", statusLabel(lead)],
    ["Interest", INTERESTS[lead.interest], lead.interest],
    ["Follow-up", formatFollowUp(lead.follow_up_at)],
    ["Attempts", lead.attempt_count],
    ["Last contacted", formatAgo(lead.last_contacted_at)],
  ].filter(([, value]) => value !== undefined && value !== ""); // nothing known, no row
  $("lead-details").replaceChildren(...facts.map(([label, value, className]) =>
    el("div", "", null, el("dt", "", label), el("dd", className, value))));

  const banner = lead.opted_out
    ? "Opted out. Do not call this person. Calls cannot be logged."
    : lead.status === "not_interested" ? "Not interested. This lead is not in the call queue." : "";
  $("lead-banner").textContent = banner;
  $("lead-banner").hidden = !banner;

  const last = lead.call_logs?.[0];
  $("last-call").hidden = !last;
  if (last) {
    $("last-call").replaceChildren(el("h3", "", "Last call"), callHeading(last),
      el("p", "notes", last.notes || "No notes."));
  }
  if (lead.call_logs) {
    $("history").replaceChildren(...lead.call_logs.map((call, index) => historyEntry(call, index === 0)));
    if (!lead.call_logs.length) $("history").append(el("li", "none", "No calls yet."));
  } else {
    $("history").replaceChildren(el("li", "skeleton box"), el("li", "skeleton box"));
  }
  updateDraftMarks();
  renderPlace();
}

// Shows the lead and gets its form ready.
function startLead(lead) {
  callSaved = false;
  renderLead(lead);
  showLeadPart("lead-content");
  showDraft(lead.opted_out ? null : readDraft(lead.id));
  $("lead-scroll").scrollTop = 0;
  $("page-status").textContent = "";
  $("lead-name").focus();
}

// Switches between the queue (phones only), the table and the lead.
function showView(view) {
  document.body.dataset.view = view;
  $("lead").hidden = view !== "lead";
  $("leads").hidden = view === "lead";
  for (const [id, name] of [["show-queue", "queue"], ["show-leads", "leads"], ["tab-lead", "lead"], ["tab-leads", "leads"]]) {
    $(id).setAttribute("aria-pressed", view === name);
  }
  $("crumb").replaceChildren();
}

// Shows whatever the address names. With nothing named, a desktop opens the top of the queue.
async function openFromAddress() {
  const { hash } = window.location;
  const id = Number(hash.match(/^#lead-(\d+)$/)?.[1]);
  const previous = currentLead?.id;
  const thisLoad = ++loadNumber;
  closeReview();
  currentLead = null;
  showView(id ? "lead" : hash === "#leads" ? "leads" : phone.matches ? "queue" : "lead");

  if (!id) {
    markSelected();
    if (document.body.dataset.view === "lead") openTopOfQueue();
    // Put the keyboard back where it was, unless the caller is typing a search.
    else if (document.activeElement !== $("search")) rowFor(previous)?.focus();
    return;
  }

  // Show what the list already knows at once, then fill in the history.
  const known = allLeads.find((lead) => lead.id === id);
  if (known) startLead(known);
  else showLeadPart("lead-skeleton");
  markSelected();
  try {
    const lead = await getJson(`/api/leads/${id}`);
    if (thisLoad !== loadNumber) return; // another lead was opened, or a save already showed newer data
    if (known) renderLead(lead);
    else startLead(lead);
    markSelected();
  } catch {
    if (thisLoad !== loadNumber) return;
    if (known) {
      $("history").replaceChildren(el("li", "none", "Could not load the history. Press Refresh. You can still log a call."));
    } else {
      closeLead();
      $("page-status").textContent = "Could not open this lead. Check your connection and try again.";
    }
  }
}

function openTopOfQueue() {
  if (!queueLoaded) {
    showLeadPart("lead-skeleton"); // the first load calls this again when the queue arrives
    return;
  }
  const next = nextItem();
  if (!next) {
    showLeadPart("lead-empty", "Queue clear.");
    return;
  }
  // replaceState, not a new address, so the Back button does not return to an empty page.
  window.history.replaceState(null, "", `#lead-${next.id}`);
  openFromAddress();
}

// Call notes are kept as a draft, but review text is not. So do not leave while some is unsaved.
function reviewIsSafe() {
  const unsaved = reviewCall && Object.entries(REVIEW_FIELDS).some(
    ([id, field]) => $(id).dataset.edited && $(id).value.trim() !== (reviewCall[`final_${field}`] || ""));
  if (!unsaved) return true;
  $("save-error").textContent = "Save or skip this review first.";
  return false;
}

// Back to the list: the queue on a phone, the table on a desktop, where the queue is always visible.
function closeLead() {
  goTo(phone.matches ? "" : "#leads");
}

// ---------- logging a call ----------

// True if the server's saved call is what this draft says. It can differ when a save worked but its
// answer was lost, and the caller then edited the notes before retrying.
function sameAsSaved(call, body) {
  const time = (value) => (value ? new Date(value).getTime() : null);
  return call.outcome === body.outcome && call.notes === body.notes && time(call.follow_up_at) === time(body.follow_up_at);
}

async function saveCall(button, thenNext) {
  const lead = currentLead;
  const draft = saveDraft();
  const body = {
    outcome: draft.outcome,
    notes: draft.notes,
    follow_up_at: draft.outcome === "call_back" ? `${draft.follow_up_at}:00+05:30` : null, // typed as IST
    client_request_id: draft.client_request_id,
  };
  // The caller may open another lead while this is saving. Then leave that lead's form alone.
  const stillOpen = () => currentLead?.id === lead.id;

  $("save-error").textContent = "";
  setSaving(button);

  let saved = null;
  let error = "Not saved. Your notes are kept.";
  try {
    const res = await api(`/api/leads/${lead.id}/calls`, { method: "POST", body: JSON.stringify(body) });
    if (res.ok) saved = await res.json();
    else if (res.status < 500) error = await errorDetail(res);
  } catch {
    // Network error or timeout. The call may or may not have reached the server, which is why
    // the retry sends the same client_request_id.
  }

  if (!saved) {
    failedSaves.add(lead.id);
    if (!stillOpen()) {
      $("page-status").textContent = `The call for ${lead.name} was not saved. Open the lead to retry.`;
      return;
    }
    setSaving(null);
    button.textContent = "Retry";
    $("save-error").textContent = error;
    button.focus();
    return;
  }

  const call = saved.call_logs.find((c) => c.client_request_id === body.client_request_id);
  const edited = !sameAsSaved(call, body);
  if (edited) writeDraft(lead.id, { ...draft, client_request_id: crypto.randomUUID() });
  else localStorage.removeItem(draftKey(lead.id));
  const retried = failedSaves.delete(lead.id);
  if (!edited) showToast(retried ? `Retry worked. Call saved for ${lead.name}.` : `Call saved for ${lead.name}.`);

  if (!stillOpen()) {
    await refreshLists();
    return;
  }
  loadNumber++; // a history request still on its way is now out of date
  callSaved = true;
  renderLead(saved);
  if (thenNext && !edited) {
    await refreshLists(); // the form stays busy until the next lead replaces it
    if (stillOpen()) goToNext();
    return;
  }
  showDraft(edited ? readDraft(lead.id) : null);
  if (edited) {
    $("draft-notice").textContent =
      "Your first try was already saved, without your later edits. They are kept here: save again to log them as another call.";
  } else {
    openReview(call);
  }
  await refreshLists();
}

// ---------- AI suggestion and review ----------

// The review step takes the place of the log form, so there is one thing to do at a time.
function showReviewForm(open) {
  for (const id of ["review-form", "skip-review", "save-review"]) $(id).hidden = !open;
  for (const id of ["log-form", "save-call"]) $(id).hidden = open; // "Save & next" works for both
  $("save-error").textContent = "";
}

function openReview(call) {
  reviewCall = call;
  $("review-form").reset();
  showReviewForm(true);
  $("review-notes").textContent = call.notes ? `Notes: ${call.notes}` : "No notes were written for this call.";
  setSaving(null);
  $("ai-message").textContent = "";
  $("ai-message").classList.remove("failed");
  $("ai-badge").hidden = true;
  setBusy($("get-ai"));
  $("final-next-date").min = istInputValue(new Date()).slice(0, 10);
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    $(id).value = call[`final_${field}`] || "";
    $(id).dataset.edited = $(id).value ? "yes" : ""; // an earlier review counts as the caller's own words
  }
  aiValues = null;
  if (isReviewed(call) && ["ok", "mock"].includes(call.ai_status)) {
    aiValues = Object.fromEntries(Object.values(REVIEW_FIELDS).map((field) => [field, call[`ai_${field}`]]));
  }
  updateAiHints();
  $("review-title").focus({ preventScroll: true });
  $("review-form").scrollIntoView({ block: "nearest" });
}

function closeReview() {
  reviewCall = null;
  showReviewForm(false);
}

// Under each field the caller has changed, shows what the AI had suggested.
function updateAiHints() {
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    const ai = aiValues?.[field];
    const changed = Boolean(ai) && $(id).value !== ai;
    $(`${id}-ai`).hidden = !changed;
    $(`${id}-ai`).textContent = changed ? `AI suggested: ${showValue(field, ai)}` : "";
  }
}

// Runs only when the caller presses the button.
async function getSuggestion() {
  const callId = reviewCall.id;
  setBusy($("get-ai"), "Asking AI…");
  $("ai-badge").hidden = true;
  $("ai-message").classList.remove("failed");
  $("ai-message").textContent = "";
  let result;
  try {
    const res = await api(`/api/calls/${callId}/ai-suggest`, { method: "POST" });
    result = res.ok ? await res.json() : { ai_status: "failed", error: `error ${res.status}` };
  } catch {
    result = { ai_status: "failed", error: "no connection" };
  }
  if (callId !== reviewCall?.id) return; // the step was closed or moved to another call
  setBusy($("get-ai"));
  // Disabling the button dropped the keyboard focus. Unless the caller moved on, put it where they need it next.
  if (document.activeElement === document.body) {
    $(result.ai_status === "failed" ? "get-ai" : "final-summary").focus();
  }

  if (result.ai_status === "failed") {
    $("ai-message").classList.add("failed");
    $("ai-message").textContent =
      `AI unavailable (${result.error}). Your call notes are saved. Fill these in yourself or retry.`;
    $("get-ai").textContent = "Retry";
    return;
  }
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    if (!$(id).dataset.edited) $(id).value = result.suggestion[field] || ""; // never replace what the caller typed
  }
  aiValues = result.suggestion;
  updateAiHints();
  $("ai-message").textContent = result.note ? `${result.note}. Fill these in yourself.` : "";
  $("ai-badge").textContent = `${result.ai_status === "mock" ? "MOCK AI" : "AI suggestion"} · review before saving`;
  $("ai-badge").hidden = Boolean(result.note);
}

async function saveReview(button, thenNext) {
  const call = reviewCall;
  const body = {};
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    body[`final_${field}`] = $(id).value.trim() || null;
  }
  if (thenNext && !isReviewed(call) && !Object.values(body).some(Boolean)) {
    goToNext(); // nothing was filled in, so there is no review to save
    return;
  }
  $("save-error").textContent = "";
  setSaving(button);
  let lead = null;
  let error = "Review not saved. What you typed is still here. Try again.";
  try {
    const res = await api(`/api/calls/${call.id}/review`, { method: "PUT", body: JSON.stringify(body) });
    if (res.ok) lead = await res.json();
    else if (res.status < 500) error = await errorDetail(res);
  } catch {
    // Network error: keep the form as it is.
  }
  const stillOpen = () => reviewCall?.id === call.id;

  if (!lead) {
    if (stillOpen()) {
      setSaving(null);
      button.textContent = "Retry";
      $("save-error").textContent = error;
      button.focus();
    } else $("page-status").textContent = "A review was not saved. Open the lead to try again.";
    return;
  }
  showToast("Review saved.");
  if (!stillOpen()) {
    await refreshLists();
    return;
  }
  loadNumber++;
  renderLead(lead);
  reviewCall = lead.call_logs.find((c) => c.id === call.id); // now saved, so it is safe to leave
  if (!thenNext) {
    closeReview();
    setSaving(null);
    $("lead-name").focus();
  }
  await refreshLists();
  if (thenNext && stillOpen()) goToNext(); // the buttons stay busy until the next lead replaces them
}

// Every save button and Ctrl+Enter come through here. It saves whichever form is showing.
function save(button, thenNext) {
  const form = $("review-form").hidden ? $("log-form") : $("review-form");
  if (button.disabled || !form.reportValidity()) return; // the browser points at what is missing
  if (form === $("review-form")) saveReview(button, thenNext);
  else saveCall(button, thenNext);
}

// ---------- events ----------

window.addEventListener("hashchange", () => {
  // The browser's Back button, or an edited address, has already moved. If that would lose review
  // text, put the open lead's address back. pushState does not fire hashchange again.
  if (reviewIsSafe()) openFromAddress();
  else window.history.pushState(null, "", `#lead-${currentLead.id}`);
});
phone.addEventListener("change", () => { // the window was made wider or narrower
  if (!currentLead) openFromAddress();
});
$("back").addEventListener("click", closeLead);
$("skip-lead").addEventListener("click", goToNext);
$("save-next").addEventListener("click", () => save($("save-next"), true));
$("save-call").addEventListener("click", () => save($("save-call"), false));
$("save-review").addEventListener("click", () => save($("save-review"), false));
$("refresh").addEventListener("click", async () => {
  setBusy($("refresh"), "Refresh");
  const id = currentLead?.id;
  const thisLoad = ++loadNumber;
  await refreshLists();
  if (id) {
    const lead = await getJson(`/api/leads/${id}`).catch(() => null);
    if (lead && thisLoad === loadNumber) renderLead(lead);
  }
  setBusy($("refresh"));
});
$("log-form").addEventListener("input", () => {
  toggleFollowUp();
  $("draft-notice").textContent = "";
  saveDraft();
});
$("review-form").addEventListener("input", (event) => {
  event.target.dataset.edited = "yes";
  updateAiHints();
});
for (const form of ["log-form", "review-form"]) { // Enter in a field must not reload the page
  $(form).addEventListener("submit", (event) => event.preventDefault());
}
$("get-ai").addEventListener("click", getSuggestion);
$("skip-review").addEventListener("click", () => {
  closeReview();
  $("lead-name").focus();
});

// First load. If the address already names a lead, both requests run together.
openFromAddress();
refreshLists().then(() => {
  if (document.body.dataset.view === "lead" && !currentLead && queueLoaded && !window.location.hash) openTopOfQueue();
});
