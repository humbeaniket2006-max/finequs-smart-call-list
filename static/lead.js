// The lead panel: details, history, logging a call, and the AI review step.

let currentLead = null; // the lead shown in the panel
let reviewCallId = null; // the call being reviewed
const REVIEW_FIELDS = { // input id -> name used by the API, without its ai_ or final_ prefix
  "final-summary": "summary",
  "final-interest": "interest",
  "final-next-action": "next_action",
  "final-next-date": "next_date",
};

// The message to show for a 4xx answer. The server explains what to fix in `detail`.
async function errorDetail(res) {
  const body = await res.json().catch(() => ({}));
  return body.detail || "Something is not valid. Check the form.";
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
  return draft;
}

function showDraft(draft) {
  $("log-form").reset();
  $("log-error").textContent = "";
  $("save-call").textContent = "Save call";
  $("draft-notice").textContent = draft ? "Draft restored" : "";
  if (draft) {
    const radio = document.querySelector(`input[name=outcome][value="${draft.outcome}"]`);
    if (radio) radio.checked = true;
    $("notes").value = draft.notes;
    $("follow-up").value = draft.follow_up_at;
  }
  toggleFollowUp();
}

// The call-back time is shown, and required, only for "Call back".
function toggleFollowUp() {
  const needed = document.querySelector("input[name=outcome]:checked")?.value === "call_back";
  $("follow-up-row").hidden = !needed;
  $("follow-up").required = needed;
  $("follow-up").min = needed ? istInputValue(new Date()) : "";
}

// ---------- showing a lead ----------

function detail(label, value) {
  return el("div", "", null, el("dt", "", label), el("dd", "", value));
}

// One reviewed value, with what the AI had suggested if the caller changed it.
function reviewedValue(call, field, label, format) {
  const final = call[`final_${field}`];
  const ai = call[`ai_${field}`];
  const value = el("dd", "", final ? format(final) : "-");
  if (ai && ai !== final) {
    // The mock summary already starts with "MOCK AI", so do not say it twice.
    const who = call.ai_status === "mock" && !ai.startsWith("MOCK AI") ? "MOCK AI" : "AI";
    value.append(el("span", "ai-said", `${who} suggested `, el("s", "", format(ai))));
  }
  return el("div", "", null, el("dt", "", label), value);
}

function historyEntry(call, isNewest) {
  const entry = el("li", "", null,
    el("div", "history-head", null, el("strong", "", OUTCOMES[call.outcome]), el("span", "muted", formatTime(call.created_at))));
  if (call.notes) entry.append(el("p", "notes", call.notes));
  if (call.follow_up_at) entry.append(el("p", "muted", `Call back agreed for ${formatTime(call.follow_up_at)}`));
  if (call.ai_status === "failed") entry.append(el("span", "badge badge-failed", "AI failed"));

  const reviewed = Object.values(REVIEW_FIELDS).some((field) => call[`final_${field}`]);
  if (reviewed) {
    const same = (text) => text;
    entry.append(el("dl", "details reviewed", null,
      reviewedValue(call, "summary", "Summary", same),
      reviewedValue(call, "interest", "Interest", (value) => INTERESTS[value]),
      reviewedValue(call, "next_action", "Next action", same),
      reviewedValue(call, "next_date", "Next date", formatDate)));
  }
  // Only the newest call: reviewing an old one would overwrite the lead with outdated plans.
  if (isNewest && !currentLead.opted_out) {
    const button = el("button", "", reviewed ? "Edit review" : "Review this call");
    button.type = "button";
    button.addEventListener("click", () => openReview(call));
    entry.append(button);
  }
  return entry;
}

// Draws details and history. Never touches the forms, so a refresh cannot wipe typed notes.
function renderLead(lead) {
  currentLead = lead;
  $("lead-name").textContent = lead.name;
  $("lead-details").replaceChildren(
    detail("Phone", lead.phone_masked),
    detail("Loan amount", formatAmount(lead.loan_amount_inr)),
    detail("Source", SOURCES[lead.source]),
    detail("Status", STATUSES[lead.status]),
    detail("Interest", INTERESTS[lead.interest] || "-"),
    detail("Follow-up", formatTime(lead.follow_up_at)),
    detail("Attempts", lead.attempt_count),
    detail("Last contacted", formatTime(lead.last_contacted_at)));

  const banner = lead.opted_out
    ? "Opted out. Do not call this person. Calls cannot be logged."
    : lead.status === "not_interested" ? "Not interested. This lead is not in the call queue." : "";
  $("lead-banner").textContent = banner;
  $("lead-banner").hidden = !banner;

  $("history").replaceChildren(...lead.call_logs.map((call, index) => historyEntry(call, index === 0)));
  if (!lead.call_logs.length) $("history").append(el("li", "muted", "No calls yet."));
}

function showPanel(open) {
  $("lead").hidden = !open;
  $("leads").hidden = open;
  document.body.classList.toggle("lead-open", open); // on a phone this also hides the queue
}

// Opens whatever lead the address names, or goes back to the lists.
async function openFromAddress() {
  const id = Number(window.location.hash.match(/^#lead-(\d+)$/)?.[1]);
  closeReview();
  if (!id) {
    currentLead = null;
    showPanel(false);
    return;
  }
  try {
    const lead = await getJson(`/api/leads/${id}`);
    if (window.location.hash !== `#lead-${id}`) return; // another lead was opened meanwhile
    renderLead(lead);
    showDraft(lead.opted_out ? null : readDraft(id));
    $("log-fields").disabled = lead.opted_out;
    $("page-status").textContent = "";
    showPanel(true);
    window.scrollTo(0, 0);
    $("lead-name").focus();
  } catch {
    $("page-status").textContent = "Could not open this lead. Check your connection and try again.";
  }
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
  $("save-call").textContent = "Saving...";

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
    if (!stillOpen()) {
      $("page-status").textContent = `The call for ${lead.name} was not saved. Open the lead to retry.`;
      return;
    }
    $("log-fields").disabled = false;
    $("log-error").textContent = error;
    $("save-call").textContent = "Retry";
    $("save-call").focus();
    return;
  }

  const call = saved.call_logs.find((c) => c.client_request_id === body.client_request_id);
  const edited = !sameAsSaved(call, body);
  if (edited) writeDraft(lead.id, { ...draft, client_request_id: crypto.randomUUID() });
  else localStorage.removeItem(draftKey(lead.id));

  if (stillOpen()) {
    renderLead(saved);
    $("log-fields").disabled = false;
    showDraft(edited ? readDraft(lead.id) : null);
    if (edited) {
      $("draft-notice").textContent =
        "Your first try was already saved, without your later edits. They are kept here: save again to log them as another call.";
    } else {
      $("draft-notice").textContent = "Call saved.";
      openReview(call);
    }
  }
  await refreshLists();
}

// ---------- AI suggestion and review ----------

function openReview(call) {
  reviewCallId = call.id;
  $("review-form").reset();
  $("review-form").hidden = false;
  $("review-notes").textContent = call.notes ? `Notes: ${call.notes}` : "No notes were written for this call.";
  $("review-error").textContent = "";
  $("ai-message").textContent = "";
  $("ai-message").classList.remove("failed");
  $("ai-badge").hidden = true;
  $("get-ai").textContent = "Get AI suggestion";
  const today = istInputValue(new Date()).slice(0, 10);
  $("final-next-date").min = today;
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    $(id).value = call[`final_${field}`] || "";
    $(id).dataset.edited = $(id).value ? "yes" : ""; // an earlier review counts as the caller's own words
  }
  $("review-title").focus();
}

function closeReview() {
  reviewCallId = null;
  $("review-form").hidden = true;
}

// Runs only when the caller presses the button.
async function getSuggestion() {
  const callId = reviewCallId;
  $("get-ai").disabled = true;
  $("ai-badge").hidden = true;
  $("ai-message").classList.remove("failed");
  $("ai-message").textContent = "Asking AI...";
  let result;
  try {
    const res = await api(`/api/calls/${callId}/ai-suggest`, { method: "POST" });
    result = res.ok ? await res.json() : { ai_status: "failed", error: `error ${res.status}` };
  } catch {
    result = { ai_status: "failed", error: "no connection" };
  }
  $("get-ai").disabled = false;
  if (callId !== reviewCallId) return; // the step was closed or moved to another call

  $("ai-message").classList.toggle("failed", result.ai_status === "failed");
  if (result.ai_status === "failed") {
    $("ai-message").textContent =
      `AI unavailable (${result.error}). Your call notes are saved. Fill these in yourself or retry.`;
    $("get-ai").textContent = "Retry AI";
    return;
  }
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    if (!$(id).dataset.edited) $(id).value = result.suggestion[field] || ""; // never replace what the caller typed
  }
  $("get-ai").textContent = "Get AI suggestion";
  $("ai-message").textContent = result.note ? `${result.note}. Fill these in yourself.` : "";
  $("ai-badge").textContent = result.ai_status === "mock" ? "MOCK AI" : "AI suggestion · review before saving";
  $("ai-badge").hidden = Boolean(result.note);
}

async function saveReview(event) {
  event.preventDefault();
  const callId = reviewCallId;
  const body = {};
  for (const [id, field] of Object.entries(REVIEW_FIELDS)) {
    body[`final_${field}`] = $(id).value.trim() || null;
  }
  $("review-error").textContent = "";
  $("save-review").disabled = true;
  let lead = null;
  let error = "Review not saved. What you typed is still here. Try again.";
  try {
    const res = await api(`/api/calls/${callId}/review`, { method: "PUT", body: JSON.stringify(body) });
    if (res.ok) lead = await res.json();
    else if (res.status < 500) error = await errorDetail(res);
  } catch {
    // Network error: keep the form as it is.
  }
  $("save-review").disabled = false;

  if (callId === reviewCallId) {
    if (!lead) {
      $("review-error").textContent = error;
      return;
    }
    renderLead(lead);
    closeReview();
    $("draft-notice").textContent = "Review saved.";
    $("lead-name").focus();
  }
  if (lead) await refreshLists();
}

// ---------- events ----------

window.addEventListener("hashchange", openFromAddress);
$("back").addEventListener("click", () => { window.location.hash = ""; });
$("refresh").addEventListener("click", async () => {
  const id = currentLead?.id;
  await refreshLists();
  if (!id) return;
  const lead = await getJson(`/api/leads/${id}`).catch(() => null);
  if (lead && currentLead?.id === id) renderLead(lead);
});
$("log-form").addEventListener("input", () => {
  toggleFollowUp();
  $("draft-notice").textContent = "";
  saveDraft();
});
$("log-form").addEventListener("submit", saveCall);
$("review-form").addEventListener("input", (event) => { event.target.dataset.edited = "yes"; });
$("review-form").addEventListener("submit", saveReview);
$("get-ai").addEventListener("click", getSuggestion);
$("skip-review").addEventListener("click", () => {
  closeReview();
  $("lead-name").focus();
});

openFromAddress();
