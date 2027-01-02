
// Join load watchdog (audit round 16): if the module/CDN imports,
// anonymous sign-in, identity load, or the first room-config snapshot
// hangs or fails, the join screen would otherwise sit disabled on
// "Checking…" forever, indistinguishable from joining being closed.
// This classic script runs even when the module below never does; the
// module clears the timer once the first config snapshot arrives
// (joining state known). If it fires, say so and offer reload +
// instructor. A late success clears the error again (module side).
(function () {
  var reloadBtn = document.getElementById("joinReloadBtn");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", function () { location.reload(); });
  }
  window.__moetermJoinTimer = setTimeout(function () {
    if (window.__moetermJoinReady) return;
    var status = document.getElementById("joinStatus");
    var message = document.getElementById("message");
    if (status) {
      status.textContent = "Connection problem";
      status.className = "status-pill closed";
    }
    if (message) {
      message.dataset.keep = "load-timeout";
      message.className = "error";
      message.textContent =
        "Still checking after 10 seconds — this is not just joining " +
        "being closed. The page could not reach the class board " +
        "(page load, sign-in, or room setup). Check your connection " +
        "and reload this page. If it keeps happening, tell your " +
        "instructor and show them this screen.";
    }
    if (reloadBtn) reloadBtn.hidden = false;
    // Already-identified student: join panel is hidden and the hub is
    // the visible screen, so flag the stuck connection there too.
    var joinPanel = document.getElementById("joinPanel");
    var hubConnection = document.getElementById("hubConnection");
    if (joinPanel && joinPanel.hidden && hubConnection) {
      hubConnection.textContent =
        "Status · Connection problem — still connecting after " +
        "10 seconds. Reload this page; tell your instructor if " +
        "it keeps happening.";
    }
  }, 10000);
})();
