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
const CALL_SAVE_LABELS = { "save-call": "Save call", "save-next": "Save & next" };
const HOLD_MS = 600; // the same time as the fill in style.css
let holdTimer = null; // runs while a save button is held down
let ignoreClick = false; // true after a hold has saved, until the next press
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
  showOutcome();
  updateDraftMarks();
}

function chosenOutcome() {
  return document.querySelector("input[name=outcome]:checked")?.value;
}

// Makes the form match the chosen outcome. The call-back time is shown, and required, only for "Call back".
function showOutcome() {
  const needed = chosenOutcome() === "call_back";
  $("follow-up-row").hidden = !needed;
  $("follow-up").required = needed;
  $("follow-up").min = needed ? istInputValue(new Date()) : "";
  slideHighlight(document.querySelector(".outcomes"));
  showHoldLabels();
}

// ---------- hold to confirm ----------
// "Not interested" takes a lead out of the queue for good, so its save button must be held down.

function needsHold() {
  return !$("log-form").hidden && chosenOutcome() === "not_interested";
}

function showHoldLabels() {
  const hold = needsHold();
  for (const [id, label] of Object.entries(CALL_SAVE_LABELS)) {
    const button = $(id);
    if (button.classList.contains("hold") === hold) continue; // leaves a "Retry" label alone
    button.classList.toggle("hold", hold);
    button.dataset.label = hold ? "Hold to save as not interested" : label;
    button.title = hold && id === "save-next" ? "Then opens the next lead" : "";
    setLabel(button, button.dataset.label);
  }
}

function startHold(button, thenNext) {
  if (button.disabled || holdTimer) return;
  const lead = currentLead;
  button.classList.add("holding"); // the CSS fills the button
  holdTimer = setTimeout(() => {
    stopHold(button);
    if (currentLead !== lead || !needsHold()) return;
    // Letting go of the mouse still sends a click. By then the next lead may be open.
    ignoreClick = true;
    save(button, thenNext, true);
  }, HOLD_MS);
}

function stopHold(button) {
  if (!button.classList.contains("holding")) return;
  clearTimeout(holdTimer);
  holdTimer = null;
  button.classList.remove("holding");
}

function showHoldHint() {
  showToast("Hold the button to confirm Not interested", "alert", "amber");
}

// A save button: a normal click saves, and a hold does when the outcome needs one.
function connectSaveButton(button, thenNext) {
  button.addEventListener("click", () => {
    if (!ignoreClick) save(button, thenNext);
  });
  button.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && needsHold()) startHold(button, thenNext);
  });
  button.addEventListener("keydown", (event) => {
    if (!["Enter", " "].includes(event.key) || event.ctrlKey || event.metaKey || !needsHold()) return;
    event.preventDefault(); // no click, which would come at once for Enter
    if (!event.repeat) startHold(button, thenNext);
  });
  button.addEventListener("keyup", () => {
    if (holdTimer) showHoldHint(); // let go too early. A mouse gets the same hint from its click.
    stopHold(button);
  });
  for (const type of ["pointerup", "pointerleave", "pointercancel", "blur"]) {
    button.addEventListener(type, () => stopHold(button));
  }
  button.addEventListener("contextmenu", (event) => { // phones open a menu on a long press
    if (needsHold()) event.preventDefault();
  });
}

// ---------- showing a lead ----------

// Shows one of the three parts of the lead view: skeleton, message, or the lead itself.
function showLeadPart(id, message) {
  for (const part of ["lead-empty", "lead-content"]) $(part).hidden = part !== id;
  if (id === "lead-skeleton") showSkeleton(id);
  else fadeSkeleton("lead-skeleton");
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
    $("session-progress").style.width = `${(place.rank / place.total) * 100}%`;
    $("session-text").replaceChildren(el("strong", "", `Lead ${place.rank} of ${place.total}`),
      ` · ${callSaved ? "Call saved" : place.tier}`);
  }
  $("crumb").replaceChildren(el("span", "muted", place ? "Call next > " : "All leads > "),
    el("strong", "", currentLead.name + (place ? ` (#${place.rank})` : "")));
  $("why").hidden = callSaved || (!queued && !excluded);
  const waiting = queued?.tier === COOLING_DOWN;
  $("why-title").textContent = !queued ? "Not in queue" : waiting ? "Wait before calling" : "Why call now";
  $("why-text").textContent = queued ? queued.reason + extraTime(queued) : excluded?.reason;
  $("why").className = `panel ${queued ? TIER_COLOURS[queued.tier] : "grey"}`;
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
    chip(OUTCOMES[call.outcome], OUTCOME_COLOURS[call.outcome]), el("span", "muted", formatAgo(call.created_at)));
}

function historyEntry(call, isNewest) {
  const entry = el("li", call.outcome, null, callHeading(call)); // the class colours the dot
  if (call.notes) entry.append(el("p", "notes", call.notes));
  if (call.follow_up_at) entry.append(el("p", "muted", `Call back agreed for ${formatTime(call.follow_up_at)}`));
  if (call.ai_status === "failed") entry.append(chip("AI failed", "red"));
  if (isReviewed(call)) entry.append(reviewLines(call));
  // Only the newest call: reviewing an old one would overwrite the lead with outdated plans.
  if (isNewest && !currentLead.opted_out) {
    const button = el("button", "secondary small", null, icon("pencil"), isReviewed(call) ? "Edit review" : "Review this call");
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
  const face = avatar(lead, "large");
  face.id = "lead-avatar";
  $("lead-avatar").replaceWith(face);
  $("lead-chips").replaceChildren(statusChip(lead), interestChip(lead));
  $("lead-amount").textContent = formatAmount(lead.loan_amount_inr);
  $("lead-phone").textContent = lead.phone_masked;
  const facts = [
    ["source", "Source", SOURCES[lead.source]],
    ["phone", "Attempts", lead.attempt_count],
    ["calendar", "Follow-up", formatFollowUp(lead.follow_up_at)],
    ["clock", "Last contacted", formatAgo(lead.last_contacted_at)],
  ].filter(([, , value]) => value !== ""); // nothing known, no entry
  $("lead-details").replaceChildren(...facts.map(([symbol, label, value]) =>
    el("div", "", null, el("dt", "", null, icon(symbol), label), el("dd", "", value))));

  const banner = lead.opted_out
    ? "Opted out. Do not call this person. Calls cannot be logged."
    : lead.status === "not_interested" ? "Not interested. This lead is not in the call queue." : "";
  $("lead-banner-text").textContent = banner;
  $("lead-banner").hidden = !banner;

  if (lead.call_logs) {
    showCalls(lead.call_logs);
  } else {
    // Keeps the room for the last call, so the form below does not move when it arrives.
    $("last-call").hidden = !lead.last_contacted_at;
    $("last-call-body").replaceChildren();
    $("history").replaceChildren();
    showSkeleton("last-call-skeleton");
    showSkeleton("history-skeleton");
  }
  updateDraftMarks();
  renderPlace();
}

function showCalls(calls) {
  const last = calls[0];
  $("last-call").hidden = !last;
  if (last) {
    $("last-call-body").replaceChildren(el("h3", "", "Last call"), callHeading(last),
      el("p", "notes", last.notes || "No notes."));
  }
  $("history").replaceChildren(...calls.map((call, index) => historyEntry(call, index === 0)));
  if (!last) $("history").append(el("li", "none", "No calls yet."));
  fadeSkeleton("last-call-skeleton");
  fadeSkeleton("history-skeleton");
}

// Shows the lead and gets its form ready.
function startLead(lead) {
  const firstLead = !$("lead-name").textContent;
  callSaved = false;
  renderLead(lead);
  showLeadPart("lead-content");
  showDraft(lead.opted_out ? null : readDraft(lead.id));
  $("lead-scroll").scrollTop = 0;
  // The cards slide up one after the other, except on page load, when the text should be readable at once.
  if (!firstLead) document.querySelectorAll("#lead-scroll .card, #why").forEach((card, index) => {
    const frames = [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }];
    animate(card, frames, { delay: Math.min(index, 5) * 30 });
  });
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
  for (const group of document.querySelectorAll(".tabs, .segments")) slideHighlight(group);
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
    // On the first load, wait for the queue too. Its "Lead 5 of 28" bar would push the lead down later.
    const [lead] = await Promise.all([getJson(`/api/leads/${id}`), firstLoad]);
    if (thisLoad !== loadNumber) return; // another lead was opened, or a save already showed newer data
    if (known) renderLead(lead);
    else startLead(lead);
    markSelected();
  } catch {
    if (thisLoad !== loadNumber) return;
    if (known) {
      $("last-call").hidden = true;
      fadeSkeleton("history-skeleton");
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
    setLabel(button, needsHold() ? "Hold to retry" : "Retry");
    $("save-error").textContent = error;
    button.focus();
    return;
  }

  const call = saved.call_logs.find((c) => c.client_request_id === body.client_request_id);
  const edited = !sameAsSaved(call, body);
  if (edited) writeDraft(lead.id, { ...draft, client_request_id: crypto.randomUUID() });
  else localStorage.removeItem(draftKey(lead.id));
  const retried = failedSaves.delete(lead.id);
  if (!edited) showToast(`${retried ? "Saved on retry" : "Saved"} · ${lead.name}`);

  if (!stillOpen()) {
    await refreshLists();
    return;
  }
  loadNumber++; // a history request still on its way is now out of date
  callSaved = true;
  justSaved = { id: lead.id, outcome: call.outcome };
  renderLead(saved);
  // Just called, so it is not next. The refresh puts it back where the server ranks it.
  queueItems = queueItems.filter((item) => item.id !== lead.id);
  const refreshed = refreshLists();
  if (edited) {
    showDraft(readDraft(lead.id));
    $("draft-notice").textContent =
      "Your first try was already saved, without your later edits. They are kept here: save again to log them as another call.";
    return;
  }
  if (thenNext) {
    await openNextAfterSave(refreshed, stillOpen);
  } else {
    showDraft(null);
    openReview(call);
  }
}

// Opens the next lead at once from the queue already on screen, while the fresh one loads.
// Only waits for the fresh queue if the old one has nobody left to call.
async function openNextAfterSave(refreshed, stillOpen) {
  if (!nextItem()) await refreshed;
  if (stillOpen()) goToNext();
}

// ---------- AI suggestion and review ----------

// The review step takes the place of the log form, so there is one thing to do at a time.
function showReviewForm(open) {
  for (const id of ["review-form", "skip-review", "save-review"]) $(id).hidden = !open;
  for (const id of ["log-form", "save-call"]) $(id).hidden = open; // "Save & next" works for both
  $("save-error").textContent = "";
  showHoldLabels(); // a review never needs a hold
}

function openReview(call) {
  reviewCall = call;
  $("review-form").reset();
  showReviewForm(true);
  $("review-notes").textContent = call.notes ? `Notes: ${call.notes}` : "No notes were written for this call.";
  setSaving(null);
  $("ai-message").textContent = "";
  $("ai-failure").hidden = true;
  $("ai-badge").hidden = true;
  setAsking($("get-ai"), false);
  setAsking($("ai-retry"), false);
  $("final-next-date").min = istInputValue(new Date()).slice(0, 10);
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    $(id).value = call[`final_${field}`] || "";
    $(id).classList.remove("from-ai");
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

// Turns the pressed button into a progress bar of the same width, and back. The save buttons stay on.
function setAsking(button, asking) {
  button.style.width = asking ? `${button.offsetWidth}px` : "";
  button.classList.toggle("asking", asking); // a bar runs through it, as nobody knows how long this takes
  setLabel(button, asking ? "Asking Gemini…" : button.dataset.label || button.querySelector(".label").textContent);
  for (const id of ["get-ai", "ai-retry"]) $(id).disabled = asking; // one question at a time
}

// Fills the bar when the answer is here, or empties it if there is none.
async function finishAsking(button, failed) {
  const bar = button.querySelector(".fill");
  const finish = animate(bar, [{ transform: getComputedStyle(bar).transform }, { transform: failed ? "scaleX(0)" : "scaleX(1)" }],
    { fill: "forwards" });
  if (!finish) return;
  await new Promise((resolve) => setTimeout(resolve, 200));
  finish.cancel();
}

// Runs only when the caller presses the button.
async function getSuggestion(button) {
  const callId = reviewCall.id;
  setAsking(button, true);
  $("ai-badge").hidden = true;
  $("ai-message").textContent = "";
  let result;
  try {
    const res = await api(`/api/calls/${callId}/ai-suggest`, { method: "POST" });
    result = res.ok ? await res.json() : { ai_status: "failed", error: `error ${res.status}` };
  } catch {
    result = { ai_status: "failed", error: "no connection" };
  }
  const moved = () => callId !== reviewCall?.id; // the step was closed or moved to another call
  if (moved()) return;
  const failed = result.ai_status === "failed";
  await finishAsking(button, failed);
  if (moved()) return;
  setAsking(button, false);
  $("ai-failure").hidden = !failed;
  // Disabling the button dropped the keyboard focus. Unless the caller moved on, put it where they need it next.
  if (document.activeElement === document.body) $(failed ? "ai-retry" : "final-summary").focus();

  if (failed) {
    $("ai-failure-text").textContent =
      `AI unavailable (${result.error}). Your call notes are saved. Fill these in yourself or retry.`;
    return;
  }
  const filled = Object.keys(REVIEW_FIELDS).filter((id) => !$(id).dataset.edited); // never replace what the caller typed
  filled.forEach((id, index) => {
    $(id).value = result.suggestion[REVIEW_FIELDS[id]] || "";
    if (!$(id).value) return;
    $(id).classList.add("from-ai"); // tinted until the caller edits it
    animate($(id), [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0)" }], { duration: 250, delay: index * 50 });
  });
  aiValues = result.suggestion;
  updateAiHints();
  $("ai-message").textContent = result.note ? `${result.note}. Fill these in yourself.` : "";
  $("ai-badge-text").textContent = result.ai_status === "mock" ? "MOCK AI" : "AI suggestion";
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
      setLabel(button, "Retry");
      $("save-error").textContent = error;
      button.focus();
    } else $("page-status").textContent = "A review was not saved. Open the lead to try again.";
    return;
  }
  showToast(`Review saved · ${lead.name}`);
  if (!stillOpen()) {
    await refreshLists();
    return;
  }
  loadNumber++;
  renderLead(lead);
  reviewCall = lead.call_logs.find((c) => c.id === call.id); // now saved, so it is safe to leave
  const refreshed = refreshLists();
  if (thenNext) {
    await openNextAfterSave(refreshed, stillOpen);
  } else {
    closeReview();
    setSaving(null);
    $("lead-name").focus();
  }
}

// Every save button and Ctrl+Enter come through here. It saves whichever form is showing.
function save(button, thenNext, held = false) {
  const form = $("review-form").hidden ? $("log-form") : $("review-form");
  if (button.disabled || !form.reportValidity()) return; // the browser points at what is missing
  if (needsHold() && !held) {
    showHoldHint();
    return;
  }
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
connectSaveButton($("save-next"), true);
connectSaveButton($("save-call"), false);
connectSaveButton($("save-review"), false);
// A new press. Listens before the buttons do ("true"), so the click that follows it counts again.
for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(type, (event) => {
    if (!event.repeat) ignoreClick = false;
  }, true);
}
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
  showOutcome();
  $("draft-notice").textContent = "";
  saveDraft();
});
$("review-form").addEventListener("input", (event) => {
  event.target.dataset.edited = "yes";
  event.target.classList.remove("from-ai");
  updateAiHints();
});
for (const form of ["log-form", "review-form"]) { // Enter in a field must not reload the page
  $(form).addEventListener("submit", (event) => event.preventDefault());
}
$("get-ai").addEventListener("click", () => getSuggestion($("get-ai")));
$("ai-retry").addEventListener("click", () => getSuggestion($("ai-retry")));
$("skip-review").addEventListener("click", () => {
  closeReview();
  $("lead-name").focus();
});

// First load. If the address already names a lead, both requests run together.
const firstLoad = refreshLists();
openFromAddress();
firstLoad.then(() => {
  if (document.body.dataset.view === "lead" && !currentLead && queueLoaded && !window.location.hash) openTopOfQueue();
});
