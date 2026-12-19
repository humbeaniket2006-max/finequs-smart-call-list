// Shared helpers, the call-next queue and the leads table.
// The lead panel is in lead.js and the keyboard shortcuts are in keys.js.

const $ = (id) => document.getElementById(id);

const OUTCOMES = { answered: "Answered", no_answer: "No answer", call_back: "Call back", not_interested: "Not interested" };
const STATUSES = { new: "New", contacted: "Contacted", call_back: "Call back", interested: "Interested", not_interested: "Not interested" };
const SOURCES = { website: "Website", facebook_ad: "Facebook ad", referral: "Referral", partner_dsa: "Partner DSA", walk_in: "Walk-in" };
const INTERESTS = { hot: "Hot", warm: "Warm", cold: "Cold" };
const TIERS = { 1: "Overdue", 2: "Due today", 3: "Hot", 4: "New", 5: "Warm", 6: "Retry", 7: "Cold or no next step", 8: "Cooling down" };
const TIER_COLOURS = { 1: "red", 2: "amber", 3: "orange", 4: "violet", 5: "yellow", 6: "teal", 7: "slate", 8: "grey" };
const STATUS_COLOURS = { new: "violet", contacted: "blue", call_back: "amber", interested: "green", not_interested: "red" };
const INTEREST_COLOURS = { hot: "orange", warm: "yellow", cold: "slate" };
const OUTCOME_COLOURS = { answered: "green", no_answer: "grey", call_back: "amber", not_interested: "red" };
const AVATAR_COLOURS = ["blue", "violet", "teal", "orange", "pink", "green"];
const OVERDUE = 1;
const DUE_TODAY = 2;
const COOLING_DOWN = 8;
const phone = window.matchMedia("(max-width: 900px)"); // the same width as in style.css

let allLeads = [];
let queueItems = [];
let excludedItems = [];
let queueLoaded = false;
let refreshNumber = 0; // goes up with every refresh, so a slow, older answer cannot replace a newer one
let justSaved = null; // { id, outcome } of the last saved call, so its row can flash once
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

// An icon from icons.svg. It is hidden from screen readers, so there is always text beside it.
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `/static/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function chip(text, colour) {
  return el("span", `chip ${colour}`, text);
}

// A circle with initials. The colour depends on the lead id, so a person always has the same one.
function avatar(lead, size = "") {
  const initials = lead.name.split(" ").map((word) => word[0]).slice(0, 2).join("");
  const node = el("span", `avatar ${size} ${AVATAR_COLOURS[lead.id % AVATAR_COLOURS.length]}`, initials);
  node.setAttribute("aria-hidden", "true");
  return node;
}

// Shows a short message that goes away by itself. For good news and hints: errors stay next to the action.
function showToast(text, symbol = "check", colour = "green") {
  const toast = el("p", `toast ${colour}`, null, icon(symbol), el("span", "", text));
  $("toasts").append(toast);
  setTimeout(() => toast.classList.add("leaving"), 4000); // fades out in CSS
  setTimeout(() => toast.remove(), 4200);
}

// ---------- button states ----------

// Changes a button's text but keeps its icon.
function setLabel(button, text) {
  const label = button.querySelector(".label");
  button.dataset.label ||= label.textContent; // the normal text, remembered the first time
  label.textContent = text;
}

// Disables a button and shows what it is doing. Call with no text to put it back.
function setBusy(button, text) {
  setLabel(button, text || button.dataset.label || button.querySelector(".label").textContent);
  button.classList.toggle("busy", Boolean(text)); // swaps the icon for a spinner
  button.disabled = Boolean(text);
}

// ---------- motion ----------
// Everything that moves from JavaScript goes through here, so "reduce motion" turns all of it off.

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Returns the animation, or nothing if motion is off.
function animate(node, frames, options = {}) {
  if (reducedMotion()) return null;
  return node.animate(frames, { duration: 200, easing: "ease-out", fill: "backwards", ...options });
}

// Moves a group's highlight to the chosen option. CSS makes it slide. It only jumps, without
// sliding, when it was not showing yet or when the layout itself changed size.
function slideHighlight(group, resized = false) {
  const glider = group.querySelector(".glider");
  const chosen = group.querySelector('[aria-pressed="true"], :checked');
  const option = chosen?.closest("button, label");
  if (!option?.offsetWidth) { // nothing chosen, or the group is hidden
    glider.classList.remove("shown");
    glider.dataset.place = "";
    return;
  }
  const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = option;
  const place = [x, y, width, height].join();
  if (place === glider.dataset.place) return;
  const jump = resized || !glider.classList.contains("shown");
  if (jump) glider.style.transition = "none";
  glider.dataset.place = place;
  glider.dataset.value = chosen.value; // the CSS picks the outcome's colour from this
  Object.assign(glider.style, { transform: `translate(${x}px, ${y}px)`, width: `${width}px`, height: `${height}px` });
  if (jump) {
    glider.getBoundingClientRect(); // makes the browser apply the jump before transitions come back
    glider.style.transition = "";
  }
  glider.classList.add("shown");
}

for (const group of document.querySelectorAll(".tabs, .segments, .outcomes")) {
  group.prepend(el("span", "glider"));
  new ResizeObserver(() => slideHighlight(group, true)).observe(group); // also runs when it stops being hidden
}

// Each skeleton lies on top of the place its content will take. The content is drawn underneath and
// the skeleton fades off it, so nothing moves and no text is ever half transparent.
function showSkeleton(id) {
  for (const fade of $(id).getAnimations()) fade.cancel();
  $(id).hidden = false;
}

function fadeSkeleton(id) {
  const layer = $(id);
  if (layer.hidden || layer.getAnimations().length) return; // gone, or already fading
  const fade = animate(layer, [{ opacity: 1 }, { opacity: 0 }], { fill: "forwards" });
  if (!fade) {
    layer.hidden = true;
    return;
  }
  fade.onfinish = () => {
    layer.hidden = true;
    fade.cancel(); // back to full opacity for next time
  };
}

// Counts a number up or down to its new value.
function countTo(node, value) {
  const from = Number(node.textContent);
  if (from === value) return;
  if (reducedMotion() || document.hidden) {
    node.textContent = value;
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const done = Math.min(Math.max((now - start) / 300, 0), 1);
    node.textContent = Math.round(from + (value - from) * done);
    if (done < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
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
  // "Overdue by 3 days" fills the line, so its date is in the title and on the open lead.
  const reason = el("span", `reason text-${TIER_COLOURS[item.tier]}`, item.reason,
    el("span", "extra", item.tier === OVERDUE ? "" : extraTime(item)));
  reason.title = item.reason + extraTime(item);
  return el("li", "", null, leadButton(item, "queue-item",
    el("span", "row-rank", null, el("span", "visually-hidden", "Number "), item.rank),
    avatar(item),
    el("span", "row-name", null, el("span", "cut", item.name), draft),
    el("span", "row-amount", formatAmount(item.loan_amount_inr)),
    reason,
    el("span", "row-phone", item.phone_masked),
    summaryLine(item.id)));
}

// One heading and list per tier, such as "Overdue 3". The server already sorted by tier.
function queueGroup(tier) {
  const items = queueItems.filter((item) => item.tier === tier);
  const colour = TIER_COLOURS[tier];
  const group = el("section", "", null,
    el("h3", "group-head", null, el("span", `dot ${colour}`), `${TIERS[tier]} `, chip(items.length, colour)),
    el("ol", "", null, ...items.map(queueRow)));
  group.id = `tier-${tier}`;
  return group;
}

// The numbers in the top bar.
function renderStats() {
  const inTier = (tier) => queueItems.filter((item) => item.tier === tier).length;
  const calledToday = allLeads.filter((lead) => lead.last_contacted_at && isToday(lead.last_contacted_at)).length;
  const numbers = { overdue: inTier(OVERDUE), today: inTier(DUE_TODAY), queue: queueItems.length, calls: calledToday };
  for (const [name, value] of Object.entries(numbers)) countTo($(`stat-${name}`).firstElementChild, value);
  $("stat-overdue").disabled = !numbers.overdue;
  $("stat-today").disabled = !numbers.today;
}

function showTier(tier) {
  if (phone.matches) goTo(""); // the queue may be behind the table
  // Wait one frame, so a queue that was hidden has its size back.
  requestAnimationFrame(() => {
    $(`tier-${tier}`)?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
  });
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

// After a save, flashes the saved lead in its outcome colour and slides every lead from its old
// place to its new one, so the caller sees where it went.
function animateMoves(oldTops) {
  for (const row of document.querySelectorAll(".queue-item")) {
    const moved = oldTops.get(row.dataset.id) - row.offsetTop; // NaN for a lead that is new here
    if (moved) animate(row, [{ transform: `translateY(${moved}px)` }, { transform: "none" }]);
    if (justSaved?.id === Number(row.dataset.id)) {
      animate(row, [{ background: `var(--${OUTCOME_COLOURS[justSaved.outcome]}-tint)` }, {}], { duration: 250, delay: 200 });
      justSaved = null;
    }
  }
}

function renderQueue({ queue, excluded }) {
  const oldTops = new Map([...document.querySelectorAll(".queue-item")].map((row) => [row.dataset.id, row.offsetTop]));
  const focusedId = document.activeElement?.dataset.id; // redrawing would lose the keyboard position
  queueItems = queue;
  excludedItems = excluded;
  queueLoaded = true;
  $("queue").replaceChildren(...[...new Set(queue.map((item) => item.tier))].map(queueGroup));
  if (!queue.length) $("queue").append(el("p", "empty", "Queue clear."));
  renderStats();
  $("queue").removeAttribute("aria-busy");
  $("not-in-queue").hidden = false;
  fadeSkeleton("queue-skeleton");
  $("excluded-title").textContent = `Not in queue (${excluded.length})`;
  $("excluded").replaceChildren(...excluded.map((item) => el("li", "", null,
    leadButton(item, "", avatar(item, "small"), el("span", "cut", item.name), el("span", "muted", item.reason)))));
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

function statusChip(lead) {
  return chip(statusLabel(lead), lead.opted_out ? "red" : STATUS_COLOURS[lead.status]);
}

function interestChip(lead) {
  return lead.interest ? chip(INTERESTS[lead.interest], INTEREST_COLOURS[lead.interest]) : "";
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
  const cell = (label, content, className) => {
    const node = el("td", className, null, content ?? "");
    node.dataset.label = label; // shown by CSS on small screens, where the header row is hidden
    return node;
  };
  const row = el("tr", "", null,
    cell("Queue", SORT_BY.rank(lead), "muted"),
    el("td", "name-cell", null, avatar(lead, "small"), el("div", "", null, name, summaryLine(lead.id))),
    cell("Phone", lead.phone_masked, "nowrap"),
    cell("Amount", formatAmount(lead.loan_amount_inr), "num"),
    cell("Source", SOURCES[lead.source], "nowrap"),
    cell("Status", statusChip(lead)),
    cell("Interest", interestChip(lead)),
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
  if (queueLoaded) fadeSkeleton("leads-skeleton"); // a search can run before the list has arrived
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
  const thisRefresh = ++refreshNumber;
  try {
    const [queue, leads] = await Promise.all([getJson("/api/queue"), getJson("/api/leads")]);
    if (thisRefresh !== refreshNumber) return; // a newer refresh has started, so this answer is old
    allLeads = leads;
    renderQueue(queue);
    renderLeads();
    renderPlace();
    $("page-status").textContent = "";
  } catch {
    if (thisRefresh !== refreshNumber) return;
    $("page-status").textContent = "Could not load the latest list. Check your connection and press Refresh.";
    if (!queueLoaded) { // first load: stop the loading placeholders
      $("queue").replaceChildren(el("p", "empty", "Not loaded"));
      $("leads-body").replaceChildren();
      fadeSkeleton("queue-skeleton");
      fadeSkeleton("leads-skeleton");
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

// On phones the search is an icon that opens into a field. Wider screens always show the field.
function showSearch(open) {
  document.querySelector(".search").classList.toggle("open", open);
  $("search-open").setAttribute("aria-expanded", open);
}

function openSearch() {
  if (!document.querySelector(".topbar").offsetWidth) return; // an open lead hides the bar on phones
  showSearch(true);
  $("search").focus();
  $("search").select();
}

$("search-open").addEventListener("click", openSearch);
$("search").addEventListener("focus", () => showSearch(true));
$("search").addEventListener("blur", () => showSearch(Boolean($("search").value)));
$("search").addEventListener("input", () => {
  renderLeads();
  if (document.body.dataset.view !== "leads") goTo("#leads"); // the results are in this table
});
$("stat-overdue").addEventListener("click", () => showTier(OVERDUE));
$("stat-today").addEventListener("click", () => showTier(DUE_TODAY));
$("status-filter").addEventListener("change", renderLeads);
for (const button of document.querySelectorAll("[data-sort]")) {
  button.addEventListener("click", () => sortBy(button.dataset.sort));
}
// The shortcuts list grows out of the "?" button and shrinks back into it. The list is centred on the
// screen, so the button's distance from the middle of the screen is its distance from the list's centre.
$("help").addEventListener("beforetoggle", () => {
  const from = $("help-button").getBoundingClientRect();
  const x = from.width ? from.left + from.width / 2 - window.innerWidth / 2 : 0; // no width: hidden on a phone
  const y = from.width ? from.top + from.height / 2 - window.innerHeight / 2 : 0;
  $("help").style.transformOrigin = `calc(50% + ${x}px) calc(50% + ${y}px)`;
});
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
