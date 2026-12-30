// MoeTerm version — SINGLE SOURCE. Bump patch per deploy batch
// (minor for a new unit, major for a workshop redesign). Every page
// loads this file and stamps [data-moeterm-version]; static-checks
// assert no page hard-codes its own version. Served-bytes check
// fetches /version.js so cache staleness is diagnosable at a glance:
// if the corner stamp is not this number, hard-refresh.
window.MOETERM_VERSION = "3.4.0";
document.addEventListener("DOMContentLoaded", () => {
  for (const el of document.querySelectorAll("[data-moeterm-version]"))
    el.textContent = "v" + window.MOETERM_VERSION;
});
