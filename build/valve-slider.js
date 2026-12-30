/* MoeTerm shared valve-slider component — SINGLE SOURCE (2026-12-28).
   Companion to valve-slider.css: the ONLY way pages set demand/stem
   on a .valve-wrap or .mt-bar. Sets --cmd/--stem (unitless %) and
   nothing else; all geometry derives in CSS from --thumb-w.
   Practice pages inline this file verbatim between MT-VALVE-SLIDER
   markers via verify/sync_valve_slider.py. */
(function () {
  "use strict";
  function clamp100(v) {
    v = Number(v);
    if (!isFinite(v)) v = 0;
    return Math.max(0, Math.min(100, v));
  }
  function setVars(el, demand, stem) {
    if (!el || !el.style) return;
    el.style.setProperty("--cmd", clamp100(demand));
    el.style.setProperty("--stem", clamp100(stem));
  }
  window.MtValve = {
    /* wrap: .valve-wrap element; demand = thumb %, stem = actual %. */
    set: setVars,
    /* el: .mt-bar element (read-only OP/replay bar), same axis. */
    bar: setVars
  };
})();
