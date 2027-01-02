
// Console load watchdog (audit round 23, mirroring the hub's join
// watchdog): the module below statically imports Firebase from a
// CDN, so a filtered school network left a normal-looking sign-in
// panel whose submit just reloaded the page — and ?test=N previews
// died the same silent way. This classic script runs even when the
// module never does; the module clears the timer once the auth
// state is known (signed out = sign-in form works; signed in =
// grant checked) or test mode has seeded. If it fires, say so and
// offer reload. A late success clears the error again (module side).
(function () {
  var reloadBtn = document.getElementById("consoleReloadBtn");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", function () { location.reload(); });
  }
  // Until the module attaches its own submit handler, a native
  // submit would just reload the page and lose the diagnostic.
  // preventDefault here does not stop the module's handler, which
  // still runs and does the sign-in when the module did load.
  var form = document.getElementById("login");
  if (form) form.addEventListener("submit", function (e) { e.preventDefault(); });
  window.__moetermConsoleTimer = setTimeout(function () {
    if (window.__moetermConsoleReady) return;
    var error = document.getElementById("loginError");
    var test = /[?&]test=\d+/.test(location.search);
    if (error) {
      error.dataset.keep = "load-timeout";
      error.textContent =
        "Still loading after 10 seconds — the console could not " +
        "start (page scripts, the Firebase library, or the " +
        "sign-in check did not load). This is not a wrong " +
        "password" + (test
          ? ", and test mode needs those same scripts even though " +
            "it never touches the real room"
          : "") +
        ". Check the connection — a school filter blocking the " +
        "Firebase library does exactly this — then reload this page.";
    }
    if (reloadBtn) reloadBtn.hidden = false;
  }, 10000);
})();
