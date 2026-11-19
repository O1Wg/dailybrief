// Runs in <head> before the page paints, so there is no flash of the wrong theme.
// Dark is the default (the look of the original Ghost site). The choice is remembered.
(function () {
  var theme = "dark";
  try {
    if (localStorage.getItem("theme") === "light") theme = "light";
  } catch (e) { /* storage blocked: keep the default */ }
  document.documentElement.dataset.theme = theme;
})();
