// Shared helpers, the call-next queue and the leads table.
// The lead panel is in lead.js and the keyboard shortcuts are in keys.js.

const $ = (id) => document.getElementById(id);

const OUTCOMES = { answered: "Answered", no_answer: "No answer", call_back: "Call back", not_interested: "Not interested" };
const STATUSES = { new: "New", contacted: "Contacted", call_back: "Call back", interested: "Interested", not_interested: "Not interested" };
const SOURCES = { website: "Website", facebook_ad: "Facebook ad", referral: "Referral", partner_dsa: "Partner DSA", walk_in: "Walk-in" };
const INTERESTS = { hot: "Hot", warm: "Warm", cold: "Cold" };
const TIERS = { 1: "Overdue", 2: "Due today", 3: "Hot", 4: "New", 5: "Warm", 6: "Retry", 7: "Cold or no next step", 8: "Cooling down" };
const OVERDUE = 1;
const DUE_TODAY = 2;
const COOLING_DOWN = 8;
const phone = window.matchMedia("(max-width: 900px)"); // the same width as in style.css

let allLeads = [];
let queueItems = [];
let excludedItems = [];
let queueLoaded = false;
let sort = { column: "rank", descending: false };

// ---------- server ----------

// Every API call goes through here, so a 401 always sends the user to login.
// Throws on a network error or timeout. The caller checks res.ok for everything else.
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000), // a sleeping free-tier server can take about a minute to wake
    ...options,
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Not authenticated");
  }
  return res;
}

async function getJson(path) {
  const res = await api(path);
  if (!res.ok) throw new Error(`${path} returned ${res.status}`);
  return res.json();
}

// ---------- page building ----------

// Creates an element. Text is always set with textContent, so names and notes can never run as HTML.
function el(tag, className, text, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  node.append(...children);
  return node;
}

// Shows a short message that goes away by itself. Only for good news: errors stay next to the action.
function showToast(text) {
  const toast = el("p", "toast", text);
  $("toasts").append(toast);
  setTimeout(() => toast.classList.add("leaving"), 4000); // fades out in CSS
  setTimeout(() => toast.remove(), 4200);
}

// Disables a button and shows what it is doing. Call with no text to put it back.
function setBusy(button, text) {
  button.dataset.label ||= button.textContent; // the normal label, remembered the first time
  button.textContent = text || button.dataset.label;
  button.classList.toggle("busy", Boolean(text)); // adds the spinner
  button.disabled = Boolean(text);
}

// ---------- formatting (always India, whatever the computer's own timezone) ----------

const istParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short",
  hour: "numeric", minute: "2-digit", hour12: true,
});

function parts(date) {
  return Object.fromEntries(istParts.formatToParts(date).map((p) => [p.type, p.value]));
}

// "Sat 19 Dec, 2:23 PM"
function formatTime(iso) {
  if (!iso) return "-";
  const p = parts(new Date(iso));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

// "2026-12-20" to "Sun 20 Dec"
function formatDate(day) {
  if (!day) return "-";
  const p = parts(new Date(`${day}T00:00:00+05:30`));
  return `${p.weekday} ${p.day} ${p.month}`;
}

// A moment as "2026-12-19T14:23" in IST, the format date inputs use.
function istInputValue(date) {
  return new Date(date.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 16);
}

function isToday(iso) {
  return istInputValue(new Date(iso)).slice(0, 10) === istInputValue(new Date()).slice(0, 10);
}

// How far a time is from now, rounded down like the server does: "20m", "2h", "3 days"
function distance(iso) {
  const minutes = Math.floor(Math.abs(new Date(iso) - Date.now()) / 60000);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? "1 day" : `${days} days`;
}

// "in 2h · 4:47 PM", "in 1 day · Sun 20 Dec, 10:00 AM" or "3 days overdue · Wed 16 Dec, 11:59 AM"
function formatFollowUp(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (date < Date.now()) return `${distance(iso)} overdue · ${formatTime(iso)}`;
  const time = formatTime(iso);
  return `in ${distance(iso)} · ${isToday(iso) ? time.split(", ")[1] : time}`;
}

function formatAgo(iso) {
  if (!iso) return "Never";
  const ago = Date.now() - new Date(iso) < 60000 ? "Just now" : `${distance(iso)} ago`;
  return `${ago} · ${formatTime(iso)}`;
}

function formatAmount(amount) {
  return `₹${amount.toLocaleString("en-IN")}`;
}

// ---------- queue ----------

// The server's reason says either how late a call is or its time. This adds the other one.
function extraTime(item) {
  if (item.tier === OVERDUE) { // short, to fit one line: the time if it was today, otherwise the day
    const [day, time] = formatTime(item.follow_up_at).split(", ");
    return ` · ${isToday(item.follow_up_at) ? time : day.slice(4)}`; // without the weekday
  }
  if (item.tier === DUE_TODAY) return ` · in ${distance(item.follow_up_at)}`;
  return "";
}

// The newest reviewed summary, cut to one line by CSS. The title shows all of it on hover.
function summaryLine(leadId) {
  const summary = allLeads.find((lead) => lead.id === leadId)?.latest_summary;
  if (!summary) return "";
  const line = el("span", "last-summary", summary);
  line.title = summary;
  return line;
}

// A row in "Call next" or "Not in queue". Both can be the open lead.
function leadButton(item, className, ...children) {
  const button = el("button", `row ${className}`, null, ...children);
  button.type = "button";
  button.dataset.id = item.id;
  button.addEventListener("click", () => goToLead(item.id));
  return button;
}

function queueRow(item) {
  const draft = el("span", "draft-dot", null, el("span", "visually-hidden", "Unsaved draft"));
  draft.title = "Unsaved draft";
  draft.dataset.draft = item.id; // shown and hidden by updateDraftMarks in lead.js
  const reason = el("span", "reason", item.reason + extraTime(item));
  reason.title = reason.textContent;
  return el("li", "", null, leadButton(item, `queue-item tier-${item.tier}`,
    el("span", "rank", item.rank),
    el("span", "row-name", null, el("span", "cut", item.name), draft),
    el("span", "row-amount", formatAmount(item.loan_amount_inr)),
    summaryLine(item.id),
    reason,
    el("span", "row-phone", item.phone_masked)));
}

// One heading and list per tier, such as "Overdue 3". The server already sorted by tier.
function queueGroup(tier) {
  const items = queueItems.filter((item) => item.tier === tier);
  const heading = el("h3", "group-head", `${TIERS[tier]} `, el("span", "muted", items.length));
  return el("section", "", null, heading, el("ol", "", null, ...items.map(queueRow)));
}

function rowFor(id) {
  return document.querySelector(`.row[data-id="${id}"]`);
}

// Marks the open lead, and only that one, and keeps it in view.
function markSelected() {
  document.querySelector(".row[aria-current]")?.removeAttribute("aria-current");
  const row = currentLead && rowFor(currentLead.id);
  row?.setAttribute("aria-current", "true");
  row?.scrollIntoView({ block: "nearest" });
}

// After a save, slides each lead from its old place to its new one, so the caller sees where it went.
function animateMoves(oldTops) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const row of document.querySelectorAll(".queue-item")) {
    const moved = oldTops.get(row.dataset.id) - row.offsetTop; // NaN for a lead that is new here
    if (!moved) continue;
    row.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: 200, easing: "ease-out" });
  }
}

function renderQueue({ queue, excluded }) {
  const oldTops = new Map([...document.querySelectorAll(".queue-item")].map((row) => [row.dataset.id, row.offsetTop]));
  const focusedId = document.activeElement?.dataset.id; // redrawing would lose the keyboard position
  queueItems = queue;
  excludedItems = excluded;
  queueLoaded = true;
  const overdue = queue.filter((item) => item.tier === OVERDUE).length;
  $("counts").textContent = `${queue.length} to call · ${overdue} overdue`;
  $("queue").replaceChildren(...[...new Set(queue.map((item) => item.tier))].map(queueGroup));
  if (!queue.length) $("queue").append(el("p", "empty", "Queue clear."));
  $("queue").removeAttribute("aria-busy");
  $("excluded-title").textContent = `Not in queue (${excluded.length})`;
  $("excluded").replaceChildren(...excluded.map((item) => el("li", "", null,
    leadButton(item, "", el("span", "cut", item.name), el("span", "muted", item.reason)))));
  animateMoves(oldTops);
  updateDraftMarks();
  markSelected();
  if (focusedId) rowFor(focusedId)?.focus();
}

// The next lead to call. After a call is saved, the open lead is cooling down or gone from the
// queue, so this is the top of the list. If the caller is only skipping it, this is the one below.
function nextItem() {
  const callable = (item) => item.tier !== COOLING_DOWN && item.id !== currentLead?.id;
  const here = queueItems.findIndex((item) => item.id === currentLead?.id);
  const skipping = here >= 0 && queueItems[here].tier !== COOLING_DOWN;
  return (skipping && queueItems.slice(here + 1).find(callable)) || queueItems.find(callable);
}

function goToNext() {
  const next = nextItem();
  if (next) goToLead(next.id);
  else goTo(""); // shows "Queue clear."
}

// ---------- leads table ----------

function statusLabel(lead) {
  return lead.opted_out ? "Opted out" : STATUSES[lead.status];
}

// What each column sorts by. An empty value always goes last.
const SORT_BY = {
  rank: (lead) => queueItems.find((item) => item.id === lead.id)?.rank,
  name: (lead) => lead.name,
  phone: (lead) => lead.phone_masked,
  amount: (lead) => lead.loan_amount_inr,
  source: (lead) => SOURCES[lead.source],
  status: statusLabel,
  interest: (lead) => ({ hot: 1, warm: 2, cold: 3 })[lead.interest],
  follow_up: (lead) => lead.follow_up_at,
};

function compareLeads(a, b) {
  const [x, y] = [SORT_BY[sort.column](a), SORT_BY[sort.column](b)];
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  const order = x < y ? -1 : x > y ? 1 : 0;
  return sort.descending ? -order : order;
}

function leadRow(lead) {
  const name = el("button", "link", lead.name);
  name.type = "button"; // a real button, so rows can be opened from the keyboard
  const cell = (label, text, className) => {
    const node = el("td", className, text);
    node.dataset.label = label; // shown by CSS on small screens, where the header row is hidden
    return node;
  };
  const row = el("tr", "", null,
    cell("Queue", SORT_BY.rank(lead), "muted"),
    el("td", "name-cell", null, name, summaryLine(lead.id)),
    cell("Phone", lead.phone_masked, "nowrap"),
    cell("Amount", formatAmount(lead.loan_amount_inr), "num"),
    cell("Source", SOURCES[lead.source], "nowrap"),
    cell("Status", statusLabel(lead), lead.opted_out ? "opted-out" : ""),
    cell("Interest", INTERESTS[lead.interest], lead.interest),
    cell("Follow-up", formatFollowUp(lead.follow_up_at)));
  row.addEventListener("click", () => goToLead(lead.id));
  return row;
}

function renderLeads() {
  const search = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const shown = allLeads.filter((lead) => lead.name.toLowerCase().includes(search)
    && (!status || (lead.opted_out ? "opted_out" : lead.status) === status)).sort(compareLeads);
  $("leads-body").replaceChildren(...shown.map(leadRow));
  $("leads-body").removeAttribute("aria-busy");
  $("leads-count").textContent = `${shown.length} of ${allLeads.length}`;
  $("no-leads").hidden = shown.length > 0;
}

function sortBy(column) {
  sort = { column, descending: sort.column === column && !sort.descending };
  for (const button of document.querySelectorAll("[data-sort]")) {
    const head = button.parentElement;
    if (button.dataset.sort === column) head.setAttribute("aria-sort", sort.descending ? "descending" : "ascending");
    else head.removeAttribute("aria-sort");
  }
  renderLeads();
}

// ---------- loading ----------

// Reloads both lists. Reports its own errors, so a failed refresh never looks like a failed save.
async function refreshLists() {
  try {
    const [queue, leads] = await Promise.all([getJson("/api/queue"), getJson("/api/leads")]);
    allLeads = leads;
    renderQueue(queue);
    renderLeads();
    renderPlace();
    $("page-status").textContent = "";
  } catch {
    $("page-status").textContent = "Could not load the latest list. Check your connection and press Refresh.";
    if (!queueLoaded) { // first load: stop the loading placeholders
      $("queue").replaceChildren(el("p", "empty", "Not loaded"));
      $("leads-body").replaceChildren();
      if (!currentLead) showLeadPart("lead-empty", "Not loaded");
    }
  }
}

// ---------- moving around ----------
// The address says what is open: #lead-5, #leads, or nothing for the top of the queue. So a page
// refresh and the browser's Back button both work. openFromAddress in lead.js reacts to changes.

function goTo(hash) {
  if (reviewIsSafe()) window.location.hash = hash;
}

function goToLead(id) {
  goTo(`#lead-${id}`);
}

$("show-queue").addEventListener("click", () => goTo(""));
$("show-leads").addEventListener("click", () => goTo("#leads"));
$("tab-lead").addEventListener("click", () => goTo(lastLeadId ? `#lead-${lastLeadId}` : ""));
$("tab-leads").addEventListener("click", () => goTo("#leads"));
$("search").addEventListener("input", () => {
  renderLeads();
  if (document.body.dataset.view !== "leads") goTo("#leads"); // the results are in this table
});
$("status-filter").addEventListener("change", renderLeads);
for (const button of document.querySelectorAll("[data-sort]")) {
  button.addEventListener("click", () => sortBy(button.dataset.sort));
}
$("logout").addEventListener("click", async () => {
  setBusy($("logout"), "Logging out…");
  try {
    await api("/api/logout", { method: "POST" });
    window.location.href = "/login";
  } catch {
    $("page-status").textContent = "Could not log out. Check your connection and try again.";
    setBusy($("logout"));
  }
});
