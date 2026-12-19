// Shared helpers, the call-next queue and the leads table. The lead panel is in lead.js.

const $ = (id) => document.getElementById(id);

const OUTCOMES = { answered: "Answered", no_answer: "No answer", call_back: "Call back", not_interested: "Not interested" };
const STATUSES = { new: "New", contacted: "Contacted", call_back: "Call back", interested: "Interested", not_interested: "Not interested" };
const SOURCES = { website: "Website", facebook_ad: "Facebook ad", referral: "Referral", partner_dsa: "Partner DSA", walk_in: "Walk-in" };
const INTERESTS = { hot: "Hot", warm: "Warm", cold: "Cold" };
const TIERS = { 1: "Overdue", 2: "Due today", 3: "Hot", 4: "New", 5: "Warm", 6: "Retry", 7: "Cold", 8: "Cooling down" };

let allLeads = [];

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

function formatAmount(amount) {
  return `₹${amount.toLocaleString("en-IN")}`;
}

// ---------- queue ----------

function queueItem(item) {
  // Tier 7 also holds leads that were contacted but have no interest recorded.
  const label = item.tier === 7 && item.interest !== "cold" ? "Contacted" : TIERS[item.tier];
  const button = el("button", `queue-item tier-${item.tier}`, null,
    el("span", "rank", item.rank),
    el("span", "queue-main", null,
      el("span", "queue-name", item.name),
      el("span", "muted", `${item.phone_masked} · ${formatAmount(item.loan_amount_inr)}`),
      el("span", "reason", item.reason)),
    el("span", `badge badge-${item.tier}`, label));
  button.type = "button";
  button.addEventListener("click", () => goToLead(item.id));
  return el("li", "", null, button);
}

function excludedItem(item) {
  const button = el("button", "link", item.name);
  button.type = "button";
  button.addEventListener("click", () => goToLead(item.id));
  return el("li", "", null, button, el("span", "muted", item.reason));
}

function renderQueue({ queue, excluded }) {
  const overdue = queue.filter((item) => item.tier === 1).length;
  $("counts").textContent = `${queue.length} to call · ${overdue} overdue`;
  $("queue").replaceChildren(...queue.map(queueItem));
  if (!queue.length) $("queue").append(el("li", "muted", "Nobody to call right now."));
  $("excluded-title").textContent = `Not in queue (${excluded.length})`;
  $("excluded").replaceChildren(...excluded.map(excludedItem));
}

// ---------- leads table ----------

function leadRow(lead) {
  const name = el("button", "link", lead.name);
  name.type = "button"; // a real button, so rows can be opened from the keyboard
  const cells = [
    ["Phone", lead.phone_masked],
    ["Amount", formatAmount(lead.loan_amount_inr)],
    ["Source", SOURCES[lead.source]],
    ["Status", STATUSES[lead.status] + (lead.opted_out ? " (opted out)" : "")],
    ["Interest", INTERESTS[lead.interest] || "-"],
    ["Follow-up", formatTime(lead.follow_up_at)],
  ].map(([label, text]) => {
    const cell = el("td", "", text);
    cell.dataset.label = label; // shown by CSS on small screens, where the header row is hidden
    return cell;
  });
  const row = el("tr", "", null, el("td", "", null, name), ...cells);
  row.addEventListener("click", () => goToLead(lead.id));
  return row;
}

function renderLeads() {
  const search = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const shown = allLeads.filter(
    (lead) => lead.name.toLowerCase().includes(search) && (!status || lead.status === status));
  $("leads-body").replaceChildren(...shown.map(leadRow));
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
  }
}

// The open lead is kept in the address (#lead-5), so a page refresh and the browser's
// Back button both work. lead.js listens for the change.
function goToLead(id) {
  window.location.hash = `lead-${id}`;
}

$("search").addEventListener("input", renderLeads);
$("status-filter").addEventListener("change", renderLeads);
$("logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    window.location.href = "/login";
  } catch {
    $("page-status").textContent = "Could not log out. Check your connection and try again.";
  }
});

refreshLists();
