// Signs in with the PIN. This page does not use api() from app.js, because there a 401 means
// "go to login" and here it means "wrong PIN".
document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("login-error");
  const button = document.getElementById("sign-in");
  const label = button.querySelector(".label");
  const pin = document.getElementById("pin");
  err.textContent = "";
  button.disabled = true;
  button.classList.add("busy");
  label.textContent = "Signing in…";
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: pin.value }),
    });
    if (res.ok) {
      window.location.href = "/";
      return;
    }
    if (res.status === 401) err.textContent = "Wrong PIN. Check it and try again.";
    else if (res.status === 429) err.textContent = "Too many wrong attempts. Wait 5 minutes, then try again.";
    else err.textContent = "Could not sign in. Try again in a moment.";
  } catch {
    err.textContent = "No connection. Check your internet and try again.";
  }
  button.disabled = false;
  button.classList.remove("busy");
  label.textContent = "Sign in";
  pin.select();
});
