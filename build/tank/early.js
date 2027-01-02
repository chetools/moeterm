
// Module-load fallback (round 10): if the module below (or any of its
// imports — Firebase CDN, tank-core) fails to load, nothing else on
// this page ever runs and the student would sit on a silent standby
// screen. This classic script arms a timer the module clears as soon
// as it starts; if it fires, say so visibly and offer the hub.
window.__tankLoadTimer = setTimeout(() => {
  const byId = (id) => document.getElementById(id);
  if (byId("phasePill")) {
    byId("phasePill").textContent = "LOAD ERROR";
    byId("phasePill").className = "pill alarm";
  }
  if (byId("ovTitle")) byId("ovTitle").textContent = "Could not load Unit 100";
  if (byId("ovText")) byId("ovText").textContent =
    "The activity page failed to load — usually a connection problem. " +
    "Check the connection, reload this page, and tell your instructor " +
    "if it keeps happening. If a round has already started, its clock may " +
    "be running — tell your instructor straight away.";
  if (byId("hubLink")) byId("hubLink").hidden = false;
  if (byId("connStatus")) byId("connStatus").textContent =
    "Load error: the activity did not start. Reload this page.";
}, 10000);
