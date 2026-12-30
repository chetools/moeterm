# Workflow gate — MoeTerm Unit 100 build (2026-12-27)

- Frozen spec: TANK-SPEC.md v1. Changes = amendment + new audit round.
- Acceptance: TANK-SPEC.md §9, defined before build.
- Bottleneck: task breadth → Swarm. Three builder tracks, disjoint file
  ownership, then independent verification, then six-viewpoint clean-round
  audit (TANK-SPEC.md §10). Builder ≠ verifier.
- Build tree: build/ (copies of repo files at HEAD 1bf1238 + new files).
  No push, no deploy, no Firebase rules deploy, no teacher credentials
  in this run. Deliverable is the reviewed build tree + audit log;
  merge/deploy is a separate user-approved step.
- Tracks:
  A. activities.js (registry) + tank.html (activity) + tank-core.js
     (pure dynamics/scoring, testable) — owner A.
  B. index.html (student hub) — owner B.
  C. roster.html (Activities tab + Awards view + results snapshot),
     firebase/database.rules.json (results node),
     ACTIVITY-INTERFACE.md (contract v2 amendment) — owner C.
- Seam contract (all tracks): config flat keys activeActivity, roundId,
  roundState (locked|armed|countdown|running|ended), heat, startAt
  (epoch ms); registry in activities.js exports ACTIVITIES with board
  config + heats; reporter activity "tank-level" schema 1; report data
  fields per TANK-SPEC.md §6; results at rooms/{room}/results/{roundId}.
- Stopping rule: clean audit round (zero confirmed findings, acceptance
  battery green, residuals recorded) or a named blocker.
- Backlog (mid-round ideas): none yet.
