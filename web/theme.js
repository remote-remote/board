// The light or dark theme. `index.html` sets it before first paint, and this owns the toggle.
import { KEYS, storage, ui } from "./state.js";

/** @param {HTMLElement} button @param {() => void} render */
export function initTheme(button, render) {
  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  const setTheme = (/** @type {string} */ t) => {
    document.documentElement.dataset.theme = ui.theme = t;
    button.textContent = t === "dark" ? "Light" : "Dark";
    button.title = t === "dark" ? "Switch to the light theme" : "Switch to the dark theme";
    render();
  };
  button.addEventListener("click", () => {
    const t = ui.theme === "dark" ? "light" : "dark";
    // Choosing the system's own theme goes back to following the system.
    if ((t === "dark") === systemDark.matches) storage.removeItem(KEYS.theme);
    else storage.setItem(KEYS.theme, t);
    setTheme(t);
  });
  systemDark.addEventListener("change", (e) => {
    if (!storage.getItem(KEYS.theme)) setTheme(e.matches ? "dark" : "light");
  });
  setTheme(document.documentElement.dataset.theme ?? "light");
}
