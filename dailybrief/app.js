// The-Daily-Brief: browser script. No framework, no build step.
// The Worker in src/worker.js guards the door and sends every page with its posts already in place,
// so all that is left for the browser is the theme button.
"use strict";

// ---------- theme toggle (theme.js already applied the saved theme) ----------
function setupThemeToggle() {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const root = document.documentElement;
  const label = () => { btn.textContent = "theme: " + root.dataset.theme; };
  label();
  btn.addEventListener("click", () => {
    const next = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) { /* ignore */ }
    label();
  });
}

setupThemeToggle();
