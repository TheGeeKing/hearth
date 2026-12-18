// Marks the page with the chosen theme, text size and density before it is
// first painted, so it never flashes in the wrong colours. Afterwards
// src/lib/appearance.ts keeps the same marks up to date: change both together.
(function () {
  var prefs = {};
  try {
    prefs = JSON.parse(localStorage.getItem("prefs")) || {};
  } catch (e) {
    // Storage unavailable or damaged: the defaults do.
  }
  var light =
    prefs.theme === "light" ||
    (prefs.theme !== "dark" && window.matchMedia("(prefers-color-scheme: light)").matches);
  var marks = document.documentElement.dataset;
  marks.theme = light ? "light" : "dark";
  marks.text = prefs.textSize || "default";
  marks.density = prefs.compact ? "compact" : "cosy";
})();
