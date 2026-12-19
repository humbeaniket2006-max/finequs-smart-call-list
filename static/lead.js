// The lead panel: summary, history, logging a call, and the AI review step.

let currentLead = null; // the lead shown in the panel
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
  $("log-error").textContent = "";
  setBusy($("save-call"));
  setBusy($("save-next"));
  $("save-call").textContent = "Save call";
  $("save-next").textContent = "Save & next";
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

function detail(label, value, className) {
  return el("div", className, null, el("dt", "", label), el("dd", "", value));
}

// The saved review as a small table. With AI, the two columns show what the caller changed.
function reviewTable(call) {
  const hasAi = call.ai_status === "ok" || call.ai_status === "mock";
  const head = el("tr", "", null, el("td"), el("th", "", "Caller saved"));
  head.lastChild.scope = "col";
  if (hasAi) {
    head.append(el("th", "", call.ai_status === "mock" ? "MOCK AI suggested" : "AI suggested"));
    head.lastChild.scope = "col";
  }
  const rows = Object.entries(FIELD_LABELS).map(([field, label]) => {
    const final = call[`final_${field}`];
    const ai = call[`ai_${field}`];
    const row = el("tr", "", null, el("th", "", label), el("td", "", final ? showValue(field, final) : "-"));
    row.firstChild.scope = "row";
    if (hasAi) {
      const changed = ai !== final && (ai || final);
      if (changed) row.className = "changed";
      const cell = el("td", "", changed || !ai ? null : "Same");
      if (changed && ai) cell.append(el("s", "", showValue(field, ai)));
      if (!ai) cell.textContent = "-";
      row.append(cell);
    }
    return row;
  });
  return el("table", "diff", null, el("thead", "", null, head), el("tbody", "", null, ...rows));
}

function isReviewed(call) {
  return Object.values(REVIEW_FIELDS).some((field) => call[`final_${field}`]);
}

function historyEntry(call, isNewest) {
  const entry = el("li", "", null,
    el("div", "history-head", null, el("strong", "", OUTCOMES[call.outcome]), el("span", "muted", formatAgo(call.created_at))));
  if (call.notes) entry.append(el("p", "notes", call.notes));
  if (call.follow_up_at) entry.append(el("p", "muted", `Call back agreed for ${formatTime(call.follow_up_at)}`));
  if (call.ai_status === "failed") entry.append(el("span", "badge failed", "AI failed"));
  if (isReviewed(call)) entry.append(reviewTable(call));
  // Only the newest call: reviewing an old one would overwrite the lead with outdated plans.
  if (isNewest && !currentLead.opted_out) {
    const button = el("button", "secondary small", isReviewed(call) ? "Edit review" : "Review call");
    button.type = "button";
    button.addEventListener("click", () => openReview(call));
    entry.append(button);
  }
  return entry;
}

// Draws the summary and history. Never touches the forms, so a refresh cannot wipe typed notes.
// A lead from the list has no call_logs yet, so its history shows as loading.
function renderLead(lead) {
  currentLead = lead;
  $("lead-name").textContent = lead.name;
  $("lead-status").textContent = STATUSES[lead.status];
  $("lead-interest").textContent = lead.interest ? INTERESTS[lead.interest] : "No interest set";
  $("lead-interest").className = `badge ${lead.interest || ""}`;
  $("lead-details").replaceChildren(
    detail("Phone", lead.phone_masked, "big"),
    detail("Loan amount", formatAmount(lead.loan_amount_inr), "big"),
    detail("Follow-up", formatFollowUp(lead.follow_up_at)),
    detail("Last contacted", formatAgo(lead.last_contacted_at)),
    detail("Attempts", lead.attempt_count),
    detail("Source", SOURCES[lead.source]));

  const banner = lead.opted_out
    ? "Opted out. Do not call this person. Calls cannot be logged."
    : lead.status === "not_interested" ? "Not interested. This lead is not in the call queue." : "";
  $("lead-banner").textContent = banner;
  $("lead-banner").hidden = !banner;

  if (lead.call_logs) {
    $("history").replaceChildren(...lead.call_logs.map((call, index) => historyEntry(call, index === 0)));
    if (!lead.call_logs.length) $("history").append(el("li", "empty", "No calls yet."));
  } else {
    $("history").replaceChildren(el("li", "skeleton tall"), el("li", "skeleton tall"));
  }
  updateDraftMarks();
}

function showPanel(open) {
  $("lead").hidden = !open;
  $("leads").hidden = open;
  document.body.classList.toggle("lead-open", open); // on a phone the lead then fills the screen
}

// Shows the lead and gets its form ready.
function startLead(lead) {
  renderLead(lead);
  showDraft(lead.opted_out ? null : readDraft(lead.id));
  $("log-fields").disabled = lead.opted_out;
  $("page-status").textContent = "";
  $("lead-skeleton").hidden = true;
  $("lead-content").hidden = false;
  updateLeadNav();
  $("lead-name").focus();
}

// Opens whatever lead the address names, or goes back to the lists.
async function openFromAddress() {
  const id = Number(window.location.hash.match(/^#lead-(\d+)$/)?.[1]);
  const previous = currentLead?.id;
  const thisLoad = ++loadNumber;
  closeReview();
  currentLead = null;
  showPanel(Boolean(id));
  markSelected(id);
  if (!id) {
    // Put the keyboard back where it was, unless the caller is typing a search.
    if (document.activeElement !== $("search")) queueButton(previous)?.focus();
    return;
  }
  $("lead").scrollTop = 0;
  window.scrollTo(0, 0);

  // Show what the list already knows at once, then fill in the history.
  const known = allLeads.find((lead) => lead.id === id);
  if (known) {
    startLead(known);
  } else {
    $("lead-skeleton").hidden = false;
    $("lead-content").hidden = true;
  }
  try {
    const lead = await getJson(`/api/leads/${id}`);
    if (thisLoad !== loadNumber) return; // another lead was opened, or a save already showed newer data
    if (known) renderLead(lead);
    else startLead(lead);
  } catch {
    if (thisLoad !== loadNumber) return;
    if (known) {
      $("history").replaceChildren(el("li", "empty", "Could not load the history. Press Refresh. You can still log a call."));
    } else {
      closeLead();
      $("page-status").textContent = "Could not open this lead. Check your connection and try again.";
    }
  }
}

// Call notes are kept as a draft, but review text is not. So do not leave while some is unsaved.
function reviewIsSafe() {
  const unsaved = reviewCall && Object.entries(REVIEW_FIELDS).some(
    ([id, field]) => $(id).dataset.edited && $(id).value.trim() !== (reviewCall[`final_${field}`] || ""));
  if (!unsaved) return true;
  $("review-error").textContent = "Save or skip this review first.";
  $("review-error").scrollIntoView({ block: "nearest" });
  return false;
}

function closeLead() {
  if (reviewIsSafe()) window.location.hash = "";
}

// ---------- logging a call ----------

// True if the server's saved call is what this draft says. It can differ when a save worked but its
// answer was lost, and the caller then edited the notes before retrying.
function sameAsSaved(call, body) {
  const time = (value) => (value ? new Date(value).getTime() : null);
  return call.outcome === body.outcome && call.notes === body.notes && time(call.follow_up_at) === time(body.follow_up_at);
}

async function saveCall(event) {
  event.preventDefault();
  const button = event.submitter || $("save-call");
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

  $("log-error").textContent = "";
  $("log-fields").disabled = true; // no double click, and no edits that would miss this save
  setBusy(button, "Saving…");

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
    $("log-fields").disabled = false;
    setBusy(button);
    button.textContent = "Retry";
    $("log-error").textContent = error;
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
  renderLead(saved);
  if (button.id === "save-next" && !edited) {
    await refreshLists(); // the form stays busy until the next lead replaces it
    if (stillOpen()) goToNext();
    return;
  }
  $("log-fields").disabled = false;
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
  $("review-form").hidden = !open;
  $("log-form").hidden = open;
}

function openReview(call) {
  reviewCall = call;
  $("review-form").reset();
  showReviewForm(true);
  $("review-notes").textContent = call.notes ? `Notes: ${call.notes}` : "No notes were written for this call.";
  $("review-error").textContent = "";
  $("ai-message").textContent = "";
  $("ai-message").classList.remove("failed");
  $("ai-badge").hidden = true;
  setBusy($("get-ai"));
  $("get-ai").textContent = "Get AI suggestion";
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
  $("review-title").focus();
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
    $("get-ai").textContent = "Retry AI";
    return;
  }
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    if (!$(id).dataset.edited) $(id).value = result.suggestion[field] || ""; // never replace what the caller typed
  }
  aiValues = result.suggestion;
  updateAiHints();
  $("get-ai").textContent = "Get AI suggestion";
  $("ai-message").textContent = result.note ? `${result.note}. Fill these in yourself.` : "";
  $("ai-badge").textContent = `${result.ai_status === "mock" ? "MOCK AI" : "AI suggestion"} · review before saving`;
  $("ai-badge").hidden = Boolean(result.note);
}

async function saveReview(event) {
  event.preventDefault();
  const button = event.submitter || $("save-review");
  const moveOn = button.id === "review-next";
  const call = reviewCall;
  const body = {};
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    body[`final_${field}`] = $(id).value.trim() || null;
  }
  if (moveOn && !isReviewed(call) && !Object.values(body).some(Boolean)) {
    goToNext(); // nothing was filled in, so there is no review to save
    return;
  }
  $("review-error").textContent = "";
  setBusy(button, "Saving…");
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
    setBusy(button);
    if (stillOpen()) {
      $("review-error").textContent = error;
      button.focus();
    } else $("page-status").textContent = "A review was not saved. Open the lead to try again.";
    return;
  }
  showToast("Review saved.");
  if (!stillOpen()) {
    setBusy(button);
    await refreshLists();
    return;
  }
  loadNumber++;
  renderLead(lead);
  reviewCall = lead.call_logs.find((c) => c.id === call.id); // now saved, so it is safe to leave
  if (!moveOn) {
    closeReview();
    $("lead-name").focus();
  }
  await refreshLists();
  setBusy(button);
  if (moveOn && stillOpen()) goToNext();
}

// ---------- events ----------

window.addEventListener("hashchange", openFromAddress);
$("back").addEventListener("click", closeLead);
$("next-lead").addEventListener("click", goToNext);
$("refresh").addEventListener("click", async () => {
  setBusy($("refresh"), "Refreshing…");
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
$("log-form").addEventListener("submit", saveCall);
$("review-form").addEventListener("input", (event) => {
  event.target.dataset.edited = "yes";
  updateAiHints();
});
$("review-form").addEventListener("submit", saveReview);
$("get-ai").addEventListener("click", getSuggestion);
$("skip-review").addEventListener("click", () => {
  closeReview();
  $("lead-name").focus();
});

// First load. If the address already names a lead, both requests run together.
refreshLists();
if (window.location.hash) openFromAddress();
