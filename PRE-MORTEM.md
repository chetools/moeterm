# MoeTerm Workshop Pre-Mortem

Written 2026-12-27, after the roster debugging session. Premise: it is the
workshop day, 30 students are in the room, and something has gone wrong.
Each entry names the failure, how likely it is, what it looks like from
the front of the room, what to do before the day, and what to do in the
moment. Items marked UNTESTED have never been exercised end to end;
everything else has been seen live or in the e2e test.

## What the system depends on

- Student browsers load static pages from Cloudflare Pages
  (moeterm.stemunleashed.org) and talk directly to Firebase Realtime
  Database over HTTPS/WSS on port 443. There is no server of ours to
  restart; if a student's page cannot reach Firebase, that student is
  out until the network path works.
- Identity is an anonymous Firebase sign-in kept in the student's
  browser storage, plus a display code kept in the same storage. The
  roster binds a name to that identity. Nothing about a student exists
  outside their browser and the database.
- The teacher console is the same database viewed after an
  Email/Password sign-in. Presence ("reporting", the green dot) means
  a report arrived within the last 5 seconds, judged by server
  timestamps.

## 1. The school network (highest environmental risk)

1.1 **Wi-Fi capacity / captive portal.** 30 laptops joining one access
point at once, possibly behind a sign-in portal page. Symptom: pages
load slowly or Firebase never connects; dots stay grey. Before: run one
student laptop on the room's Wi-Fi through the whole flow (register,
practice, see the card) on a prior visit if at all possible. In the
moment: stagger the join ("rows 1–2 first"), and keep a phone hotspot
ready as the teacher-console fallback — the console only needs the
database, so the projector view can survive on a hotspot even if some
students cannot.

1.2 **School firewall / content filter blocks a host.** The pages come
from moeterm.stemunleashed.org (a domain a filter may categorise as
unknown) and data goes to *.firebaseio.com and
www.googleapis.com / identitytoolkit. Symptom: page loads but
registration spins or fails for every student at once. Before: the same
prior-visit test catches this. In the moment: hotspot for the teacher;
for students there is no workaround — this is the one failure that can
cancel the board. Probability low, impact total.

1.3 **WebSocket upgrade blocked, long-polling fallback.** Firebase
falls back automatically; presence may lag. Acceptable degradation;
no action.

## 2. Firebase plan limits (Spark, free)

2.1 **100 simultaneous connections.** 30 students + teacher console +
spares is roughly 35. Risk appears only if every student opens several
tabs or the room is shared with another class. Before: one tab per
student, stated in the instructions. The e2e leftover rooms do not hold
connections. Low risk.

2.2 **Download quota (10 GB/month) and storage (1 GB).** A 4-hour
session at 2 reports/second/student is far below both. No risk in one
workshop; the history ring is capped server-side per student.

2.3 **No SLA.** A Firebase outage on the day is possible and
unfixable from the room. Fallback is the verbal activity; probability
very low.

## 3. Registration and identity (highest friction risk — seen live)

3.1 **"That name has been taken" for the student's own name.** Happens
when a browser loses its saved identity: cleared site data, a private
window, a different browser, or a school policy that wipes storage on
logout (managed Chromebooks are the real concern — UNTESTED on a school
device). The student then cannot reclaim their own name. Remedy, which
works and was verified: teacher deletes the name on the roster, student
registers again. Drill this once before the day so it is a 20-second
fix, not a mystery.

3.2 **Duplicate first names.** Two students who both choose "Alex"
collide; the second is rejected and confused. Before: instruct
"first name + last initial" at the start. In the moment: the second
student adds the initial.

3.3 **A practice tab opened before registering shows NOT
REGISTERED.** The activity checks identity once at load. Seen live
2026-12-27. Remedy: reload the activity tab after registering.
Instruct: "register first, then open the activity; if it says NOT
REGISTERED, reload it."

3.4 **Joke or misspelled names.** Roll call is the control: read names
aloud, delete any with no hand raised, rename the misspelled. Rename
is built and its rules path is covered by the e2e test; a live Rename
click in the console is still UNTESTED (it is dialog-gated).

3.5 **Admit-one bottleneck.** After locking, each extra student needs
Admit one from the teacher, one at a time. Covered by the e2e test;
the live console sequence is UNTESTED. Keep joining open until roll
call is done, then lock — admit-one is for stragglers only.

## 4. The teacher console

4.1 **Sign-in fails on the day.** Causes: password forgotten, or the
password was changed (it appeared in a chat screenshot on 2026-12-27;
a change was recommended) and the new one is not at hand. Before:
sign in the day before on the exact laptop and browser that will drive
the projector, and leave that tab signed in — the session persists
across reloads (verified). Keep the password in a password manager,
not in chat or in the repo.

4.2 **Projector shows the sign-in form.** The console only shows the
board after teacher sign-in in that browser. Use the same laptop and
browser as the day-before check. A second window signed in as the same
teacher stays synchronised (verified behaviour of the listeners);
actions in both are last-write-wins.

4.3 **Accidental Reset room.** It asks for confirmation, and it wipes
roster, names, codes, reports and history and closes joining. Do not
click it during the workshop. Export JSON first if the data matters —
scores are not kept anywhere else after a reset, and the board's
history ring holds only the last ~30 seconds per student.

4.4 **Export JSON** is fixed in the rules (teacher room read) but the
download itself is UNTESTED live. Test it in the day-before check.

4.5 **Readability.** 30 cards on a projector: UNTESTED at distance.
Day-before: open the console with a few test students reporting, stand
at the back of the room, set browser zoom so names and scores read
clearly, and note the zoom level.

4.6 **Four-hour soak — UNTESTED.** The console tab accumulates
sparkline points in memory and in local storage. Caps exist in the
reporter; the console's merge is bounded by the server history ring,
but nobody has run the console for 4 hours. Mitigation if it slows:
reload the console tab; the board rebuilds from the database and the
last ~30 s of history. The day-before check can include a 30-minute
soak with several reporters running.

## 5. Live-board correctness

5.1 **Background-tab throttling (likely, cosmetic).** Browsers slow
timers in tabs the student is not looking at; reports then arrive in
bursts and a card can dim to "no signal" although the student is
working in another tab. Seen in mild form as presence flicker (a
separate lookup bug, fixed 2026-12-27 in c52f32c). Instruct: keep the
activity tab in front during activities. Do not chase dim cards during
a run; check at the next pause.

5.2 **Laptop sleep.** Lid closed or sleep stops reporting; the card
dims after ~5 s and the disconnect marker lands server-side. On wake,
reporting resumes on its own (the reporter keeps its interval; a
reload also works). Expect a few dim cards after every break.

5.3 **Clock skew.** Presence is judged on server timestamps, so a
wrong student clock does not corrupt the board. The "joined" time in
roll call uses the viewer'
...[truncated 4477 chars]