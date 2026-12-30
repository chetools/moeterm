# Pre-mortem — Unit 100 build (before code, 2026-12-27)

Assume it failed in the classroom. Why?

1. Students start early / out of sync → activity page enforces config
   state itself; start from server timestamp; direct URL = standby.
2. Invisible button labels (already happened in mocks) → explicit
   fg/bg pairs + rendered-screenshot acceptance check.
3. Overflowed card dims as no-signal → frozen-state reporting (§5).
4. Results lost when next heat overwrites live state → snapshot at
   heat end before re-arm; snapshot failure blocks re-arm with message.
5. Rules reject new writes ($other validate false) → results node in
   rules + rules test; config keys are flat scalars (already allowed).
6. Clock skew makes heats unfair → startAt server epoch + offset from
   Firebase server time; schedule by elapsed, not wall clock.
7. Reload mid-heat restarts score → localStorage resume keyed roundId;
   resume restores h, IAE, peak, travel, overflow state.
8. Teacher arms wrong heat / double-start → Start disabled unless
   armed; roundId unique per start; End requires confirm if running.
9. Board sort shows rank 1864 (encoding leak) → labels map names it
   "Rank"; score field in detail line; audit viewpoint 2 checks.
10. Chromebook performance with 30 dual trends → existing Stage-4
    hardening; test mode preview; tank canvas redraw throttled.
11. Student tab backgrounded → rAF stops; integrate by elapsed wall
    time in substeps on resume, not frame count.
12. Award metric gaming (smoothest valve by doing nothing) → awards
    restricted to finishers where spec says; winner still by score.
