# MoeTerm Tier-3 Redesign - North Star

## Contract Header
- Repo: chetools/moeterm. Base: adcd994349ceb83eede1a9c324435756ca295998.
- Baseline tag: single-tank-baseline-20270102-modular. Branch: feat/two-tank-redesign.
- No merge to main. No production deploy. Wave 2 (two-tank ODE physics, Unit 200 3-stage redesign) is deferred to MT-019.
- build/activities.js is the sole runtime source for unit IDs, titles, round order, and descriptions for Teacher Activities, Student Hub, and all unit pages.
- Priority #0: Human Playability. Reaction delay 0.7-1.0 s. Reachable Ku: at least 4 clean cycles without Tank 1 overflow. P-only control uses tau_I = Infinity in solver and UI alike.

## Stage 0 - Four-Unit Arc
- Unit 100: R1 Manual, R2 Manual + Lag, R3 Manual + Lag + Measured Drain, R4 P-only, R5 PI.
- Unit 200: PI tuning on the single tank (unchanged in this wave).
- Unit 210: two-loop practice with Q/A and P/L keyboard control.
- Unit 300: R1 Manual, R2 Two Independent PI Loops, R3 Coordinated / Decoupled PI Controller.

## Locked Decisions
- Lag is introduced once, in Unit 100 R2. Later rounds keep only a compact tag or Math reference, with no repeated lag warning pages or banners.
- Unit 110 is merged into Unit 100 R3 (Manual + Lag + Measured Drain Disturbance, folded from Unit 110 R1). build/drain-sound.js stays active and wired to Unit 100 R3. Unit 110 R2 is deleted.
- Unit 300 step-test "Measure the Gain Matrix" (heat 2.5) is deleted.
- Teacher Console: sticky compact top control strip, at most 10% of viewport height, one row: round selector, Arm/Start/Pause/Disturb/Reset, timer, status badge. No scroll jumps on phase transitions; no layout-shifting banners.
- Student views: armed state is a compact non-occluding top status strip. No workspace-blocking overlays for ARMED, PAUSED, DISTURBANCE, ENDED, or SYNCED broadcasts.
- Unit 300 FV-302: P/L keyboard input updates demand state and slider value in lockstep. Q/A and P/L verified on Units 210 and 300.
- Copy: plain language only. No gamer or hype copy, no "Beat" section labels, no invented jargon; say "faded previous curve" rather than "ghost traces". No em-dashes in the student armed strip text.

## Triage - Pre-existing Test Failures (12)
The 12 pre-existing failures recorded at baseline are triaged in harness/locks.json under pre_existing_failures: each is marked keep, update, or retire in Wave 1 when it asserts a deleted feature (Final Boss, Rematch, Unit 300 step-test, standalone Unit 110). No pre-existing failure is silently dropped.
