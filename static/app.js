// Shared helpers, the call-next queue and the leads table.
// The lead panel is in lead.js and the keyboard shortcuts are in keys.js.

const $ = (id) => document.getElementById(id);

const OUTCOMES = { answered: "Answered", no_answer: "No answer", call_back: "Call back", not_interested: "Not interested" };
const STATUSES = { new: "New", contacted: "Contacted", call_back: "Call back", interested: "Interested", not_interested: "Not interested" };
const SOURCES = { website: "Website", facebook_ad: "Facebook ad", referral: "Referral", partner_dsa: "Partner DSA", walk_in: "Walk-in" };
const INTERESTS = { hot: "Hot", warm: "Warm", cold: "Cold" };
const TIERS = { 1: "Overdue", 2: "Due today", 3: "Hot", 4: "New", 5: "Warm", 6: "Retry", 7: "Cold", 8: "Cooling down" };
const OVERDUE = 1;
const DUE_TODAY = 2;
const COOLING_DOWN = 8;

let allLeads = [];
let queueItems = [];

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
  if (text) {
    button.dataset.label ||= button.textContent;
    button.textContent = text;
  } else if (button.dataset.label) {
    button.textContent = button.dataset.label;
    delete button.dataset.label;
  }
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
  if (!iso) return "-";
  const date = new Date(iso);
  if (date < Date.now()) return `${distance(iso)} overdue · ${formatTime(iso)}`;
  const today = istInputValue(date).slice(0, 10) === istInputValue(new Date()).slice(0, 10);
  const time = formatTime(iso);
  return `in ${distance(iso)} · ${today ? time.split(", ")[1] : time}`;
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
  if (item.tier === OVERDUE) return ` · ${formatTime(item.follow_up_at).slice(4)}`; // no weekday, to fit one line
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

function queueItem(item) {
  // Tier 7 also holds leads that were contacted but have no interest recorded.
  const label = item.tier === 7 && item.interest !== "cold" ? "Contacted" : TIERS[item.tier];
  const draft = el("span", "badge draft", "Draft");
  draft.dataset.draft = item.id; // shown and hidden by updateDraftMarks in lead.js
  const button = el("button", `queue-item tier-${item.tier}`, null,
    el("span", "rank", item.rank),
    el("span", "queue-main", null,
      el("span", "queue-head", null,
        el("span", "queue-name", item.name), draft, el("span", `badge tier-badge-${item.tier}`, label)),
      summaryLine(item.id),
      el("span", "", null, el("span", "reason", item.reason), el("span", "extra-time", extraTime(item))),
      el("span", "queue-facts", `${formatAmount(item.loan_amount_inr)} · ${item.phone_masked}`)));
  button.type = "button";
  button.dataset.id = item.id;
  button.addEventListener("click", () => goToLead(item.id));
  return el("li", "", null, button);
}

function excludedItem(item) {
  const button = el("button", "link", item.name);
  button.type = "button";
  button.addEventListener("click", () => goToLead(item.id));
  return el("li", "", null, button, el("span", "muted", item.reason));
}

function queueButton(id) {
  return document.querySelector(`.queue-item[data-id="${id}"]`);
}

// Highlights the open lead in the queue and keeps it in view.
function markSelected(id) {
  document.querySelector(".queue-item[aria-current]")?.removeAttribute("aria-current");
  const button = id ? queueButton(id) : null;
  button?.setAttribute("aria-current", "true");
  button?.scrollIntoView({ block: "nearest" });
}

// After a save, slides each lead from its old place to its new one, so the caller sees where it went.
function animateMoves(oldTops) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const button of document.querySelectorAll(".queue-item")) {
    const moved = oldTops.get(button.dataset.id) - button.offsetTop; // NaN for a lead that is new here
    if (!moved) continue;
    button.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: 200, easing: "ease-out" });
  }
}

function renderQueue({ queue, excluded }) {
  const oldTops = new Map([...document.querySelectorAll(".queue-item")].map((b) => [b.dataset.id, b.offsetTop]));
  const focusedId = document.activeElement?.dataset.id; // redrawing would lose the keyboard position
  queueItems = queue;
  const overdue = queue.filter((item) => item.tier === OVERDUE).length;
  $("counts").textContent = `${queue.length} to call · ${overdue} overdue`;
  $("queue").replaceChildren(...queue.map(queueItem));
  if (!queue.length) $("queue").append(el("li", "empty", "Queue clear. Nice work."));
  $("queue").removeAttribute("aria-busy");
  $("excluded-title").textContent = `Not in queue (${excluded.length})`;
  $("excluded").replaceChildren(...excluded.map(excludedItem));
  animateMoves(oldTops);
  updateDraftMarks();
  markSelected(currentLead?.id);
  updateLeadNav();
  if (focusedId) queueButton(focusedId)?.focus();
}

// The next lead to call. After a call is saved, the open lead is cooling down or gone from the
// queue, so this is the top of the list. If the caller is only skipping it, this is the one below.
function nextItem() {
  const callable = (item) => item.tier !== COOLING_DOWN && item.id !== currentLead?.id;
  const here = queueItems.findIndex((item) => item.id === currentLead?.id);
  const skipping = here >= 0 && queueItems[here].tier !== COOLING_DOWN;
  return (skipping && queueItems.slice(here + 1).find(callable)) || queueItems.find(callable);
}

// The line above an open lead: where it is, and which lead comes next.
function updateLeadNav() {
  const place = queueItems.find((item) => item.id === currentLead?.id);
  if (currentLead) {
    $("crumb").replaceChildren(
      el("span", "muted", place ? "Call next > " : "All leads > "),
      el("strong", "", place ? `${currentLead.name} (#${place.rank})` : currentLead.name));
  }
  const next = nextItem();
  $("next-lead").textContent = next ? `Next: ${next.name}` : "Queue clear";
  $("next-lead").disabled = !next;
}

function goToNext() {
  const next = nextItem();
  if (next) {
    goToLead(next.id);
  } else {
    showToast("Queue clear. Nice work.");
    closeLead();
  }
}

// ---------- leads table ----------

function leadRow(lead) {
  const name = el("button", "link", lead.name);
  name.type = "button"; // a real button, so rows can be opened from the keyboard
  const cells = [
    ["Phone", lead.phone_masked, "nowrap"],
    ["Amount", formatAmount(lead.loan_amount_inr), "nowrap"],
    ["Source", SOURCES[lead.source]],
    ["Status", STATUSES[lead.status] + (lead.opted_out ? " (opted out)" : "")],
    ["Interest", INTERESTS[lead.interest] || "-"],
    ["Follow-up", formatFollowUp(lead.follow_up_at), "follow-up"],
  ].map(([label, text, className]) => {
    const cell = el("td", className, text);
    cell.dataset.label = label; // shown by CSS on small screens, where the header row is hidden
    return cell;
  });
  const row = el("tr", "", null, el("td", "", null, name, summaryLine(lead.id)), ...cells);
  row.addEventListener("click", () => goToLead(lead.id));
  return row;
}

function renderLeads() {
  const search = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const shown = allLeads.filter(
    (lead) => lead.name.toLowerCase().includes(search) && (!status || lead.status === status));
  $("leads-body").replaceChildren(...shown.map(leadRow));
  $("leads-body").removeAttribute("aria-busy");
  $("no-leads").hidden = shown.length > 0;
}

// ---------- loading ----------

// Reloads both lists. Reports its own errors, so a failed refresh never looks like a failed save.
async function refreshLists() {
  try {
    const [queue, leads] = await Promise.all([getJson("/api/queue"), getJson("/api/leads")]);
    allLeads = leads;
    renderQueue(queue);
    renderLeads();
    $("page-status").textContent = "";
  } catch {
    $("page-status").textContent = "Could not load the latest list. Check your connection and press Refresh.";
    if (!allLeads.length) { // first load: stop the loading placeholders
      $("queue").replaceChildren(el("li", "empty", "Not loaded."));
      $("leads-body").replaceChildren();
    }
  }
}

// The open lead is kept in the address (#lead-5), so a page refresh and the browser's
// Back button both work. lead.js listens for the change.
function goToLead(id) {
  if (reviewIsSafe()) window.location.hash = `lead-${id}`;
}

// On a phone, shows either the queue or the table. Wider screens always show both.
function showList(name) {
  document.body.classList.toggle("show-leads", name === "leads");
  $("show-queue").setAttribute("aria-pressed", name === "queue");
  $("show-leads").setAttribute("aria-pressed", name === "leads");
}

$("show-queue").addEventListener("click", () => showList("queue"));
$("show-leads").addEventListener("click", () => showList("leads"));
$("search").addEventListener("input", () => {
  renderLeads();
  showList("leads");
  if (currentLead) closeLead(); // the results are in the table, behind the open lead
});
$("status-filter").addEventListener("change", renderLeads);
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
