// Keyboard shortcuts, so the whole queue can be worked without a mouse.
// They are listed for the caller in the "?" popover in index.html.

const OUTCOME_KEYS = ["answered", "no_answer", "call_back", "not_interested"]; // keys 1 to 4

function isTyping(target) {
  return target.matches("textarea, select, input:not([type=radio])");
}

// J and K move keyboard focus through the queue, so Enter then opens the focused lead by itself.
function moveInQueue(step) {
  const buttons = [...document.querySelectorAll(".queue-item")];
  let here = buttons.indexOf(document.activeElement);
  if (here < 0) here = buttons.findIndex((button) => button.hasAttribute("aria-current"));
  const next = Math.min(Math.max(here + step, 0), buttons.length - 1);
  buttons[next]?.focus();
}

// Picks an outcome, then goes to the field the caller fills in next.
function chooseOutcome(value) {
  if (!currentLead || $("log-form").hidden || $("log-fields").disabled) return;
  const radio = document.querySelector(`input[name=outcome][value="${value}"]`);
  radio.checked = true;
  radio.dispatchEvent(new Event("input", { bubbles: true })); // saves the draft, like a click does
  $(value === "call_back" ? "follow-up" : "notes").focus();
}

// First press saves the call. In the review that follows, it saves that and opens the next lead.
function saveCurrentForm() {
  if (!currentLead) return;
  const reviewing = !$("review-form").hidden;
  if (reviewing && place) save($("session-save"), true);
  else save($(reviewing ? "save-review" : "save-call"), false);
}

document.addEventListener("keydown", (event) => {
  if (event.isComposing) return; // an input method is building a character
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    saveCurrentForm();
    return;
  }
  if (event.key === "Escape") {
    // The browser closes the help popover on Esc. Only close the lead when help is not open.
    if (!$("help").matches(":popover-open") && currentLead) closeLead();
    return;
  }
  if (isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;

  const key = event.key.toLowerCase();
  if (key === "j") moveInQueue(1);
  else if (key === "k") moveInQueue(-1);
  else if (key === "?") $("help").togglePopover();
  else if (["1", "2", "3", "4"].includes(key)) chooseOutcome(OUTCOME_KEYS[key - 1]);
  else return;
  event.preventDefault(); // so "1" is not typed into the field that just got focus
});
