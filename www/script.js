/* =========================================================================
   Dropwire: small, dependency-free interactions.
   Only job: a light/dark theme toggle that respects the OS preference by
   default and remembers an explicit user choice. No trackers, no analytics.
   ========================================================================= */
(function () {
  "use strict";

  var STORAGE_KEY = "dropwire-theme";
  var root = document.documentElement;
  var toggle = document.getElementById("theme-toggle");
  if (!toggle) return;

  var mql = window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  // Resolve what the user is *currently* seeing.
  function effectiveTheme() {
    var explicit = root.getAttribute("data-theme");
    if (explicit === "light" || explicit === "dark") return explicit;
    return mql && mql.matches ? "dark" : "light";
  }

  // Keep the button's label in sync with what's on screen. The label names the
  // action ("Switch to light theme"), so the button carries no pressed state:
  // announcing both would contradict itself.
  function syncToggle() {
    var isDark = effectiveTheme() === "dark";
    toggle.setAttribute(
      "aria-label",
      isDark ? "Switch to light theme" : "Switch to dark theme"
    );
    toggle.title = isDark ? "Switch to light theme" : "Switch to dark theme";
    var m = document.getElementById("meta-theme-color");
    if (m) m.content = effectiveTheme() === "dark" ? "#07162c" : "#eef3fb";
  }

  toggle.addEventListener("click", function () {
    var next = effectiveTheme() === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (e) {
      /* storage may be unavailable (private mode); the toggle still works for the session */
    }
    syncToggle();
  });

  // If the user has no explicit choice, follow OS changes live.
  if (mql) {
    var onChange = function () {
      var saved;
      try {
        saved = localStorage.getItem(STORAGE_KEY);
      } catch (e) {
        saved = null;
      }
      if (saved !== "light" && saved !== "dark") syncToggle();
    };
    if (mql.addEventListener) mql.addEventListener("change", onChange);
    else if (mql.addListener) mql.addListener(onChange);
  }

  syncToggle();
})();

/* =========================================================================
   Point the first button at the installer for this visitor's system, and mark
   it in the list. Read here and nowhere else: nothing is sent.
   ========================================================================= */
(function () {
  "use strict";
  var get = document.getElementById("get");
  if (!get) return;
  var ua = navigator.userAgent;
  var os = /android|iphone|ipad|mobile/i.test(ua) ? null
    : /windows/i.test(ua) ? "windows"
      : /mac/i.test(ua) ? "mac"
        : /linux|x11/i.test(ua) ? "linux" : null;
  var card = os && document.querySelector('.system[data-os="' + os + '"]');
  if (!card) return;
  card.classList.add("yours");
  var link = card.querySelector(".btn");
  get.textContent = os === "linux" ? "Download for Linux" : link.textContent;
  // Linux has three kinds of package, so that one goes to the list.
  if (os !== "linux") get.href = link.href;
})();
