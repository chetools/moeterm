#!/usr/bin/env node
// MoeTerm roster end-to-end test against the LIVE Firebase project.
//
// Exercises the exact rules paths the pages use, in a throwaway room
// (never the real classroom room), and cleans up after itself:
//
//   teacher opens joining -> student registers "Nova"
//   duplicate "n o v a" rejected -> registered student can report
//   multi-separator name "Mary Ann Smith" registers
//   display-code collision rejected, fresh code succeeds
//   teacher locks roster -> new registration rejected
//   admit-one -> exactly one late registration, the next rejected,
//     two racing claims for one slot -> exactly one success,
//     a bystander cannot drain the slot without registering
//   teacher deletes a name -> bindings verifiably gone, reports rejected
//   teacher renames -> old name rejected, new name accepted
//   teacher rename onto another student's name -> rejected
//   unregistered identity cannot report at all
//   students cannot touch config, other students, bindings, or even
//     their own roster entry after claiming it
//   malformed payloads (report data, history points, config values)
//     are rejected, and a denied report leaves the last good one intact
//   history append, prune delete, and session wipe paths all work
//
// Denial checks require HTTP 401 (the REST shape of a rules denial,
// for both .write and .validate rejections). Setup failures abort the
// run immediately instead of cascading into product-sounding FAILs.
// Rejected claims are followed by residue checks; successful claims
// are read back field by field.
//
// Usage (teacher password stays in your terminal, never in chat):
//   TEACHER_EMAIL=you@example.com TEACHER_PASSWORD='...' \
//     node tests/roster-e2e.mjs
//
// Optional: MOETERM_ROOM=e2e-<something> pins the test room name (it
// must start with "e2e-"; anything else is refused so a typo cannot
// aim the seed and cleanup at a real room). KEEP_ROOM=1 skips cleanup
// for diagnosis; the next run in the same room wipes it first anyway.
// Requires Node 19+ (global fetch and crypto). No dependencies.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// The config lives at firebase/public/ in the handoff zip layout and at
// the repository root in the repo layout; accept either.
const configPath = [
  join(here, "..", "public", "firebase-config.js"),
  join(here, "..", "..", "firebase-config.js"),
].find((candidate) => existsSync(candidate));
const configText = readFileSync(configPath, "utf8");
const pick = (key) => configText.match(new RegExp(`${key}:\\s*"([^"]+)"`))?.[1];
const apiKey = pick("apiKey");
const databaseURL = pick("databaseURL")?.replace(/\/$/, "");
if (!apiKey || !databaseURL) {
  console.error("Could not read apiKey/databaseURL from firebase-config.js");
  process.exit(2);
}
if (!globalThis.crypto?.getRandomValues) {
  console.error("This test needs Node 19+ (global crypto.getRandomValues).");
  process.exit(2);
}
const email = process.env.TEACHER_EMAIL;
const password = process.env.TEACHER_PASSWORD;
if (!email || !password) {
  console.error("Set TEACHER_EMAIL and TEACHER_PASSWORD in the environment.");
  process.exit(2);
}
const room = process.env.MOETERM_ROOM ||
  `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
if (!room.startsWith("e2e-") || !/^[A-Za-z0-9-]+$/.test(room)) {
  console.error(`Refusing room "${room}": test rooms must start with "e2e-" ` +
    "and contain only letters, digits and hyphens (a name containing " +
    '"/" or ".." could resolve outside the test room).');
  process.exit(2);
}
console.log(`Test room: ${room} (throwaway; deleted at the end)`);

let passed = 0, failed = 0, aborted = false;
function check(label, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  ok ? passed++ : failed++;
}
class Fatal extends Error {}
function requireSetup(label, ok, detail = "") {
  check(label, ok, detail);
  if (!ok) throw new Fatal(label);
}

async function authRequest(endpoint, body) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}?key=${apiKey}`,
    { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${endpoint}: ${data?.error?.message || res.status}`);
  return { uid: data.localId, token: data.idToken };
}
const teacherSignIn = () =>
  authRequest("signInWithPassword", { email, password, returnSecureToken: true });
const studentSignIn = () =>
  authRequest("signUp", { returnSecureToken: true }); // anonymous

async function db(user, method, path, body) {
  const res = await fetch(`${databaseURL}/${path}.json?auth=${user.token}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}
// A denial is HTTP 401 with a Permission denied body, for .write and
// .validate rejections alike; a 401 of any other kind (an expired or
// malformed token never reaches rules evaluation) does not count.
const denied = (res) => res.status === 401 &&
  typeof res.data?.error === "string" &&
  res.data.error.includes("Permission denied");
const get = (user, path) => db(user, "GET", path);

const normalize = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => [...crypto.getRandomValues(new Uint8Array(6))]
  .map((b) => ALPHABET[b % ALPHABET.length]).join("");

// Mirrors claimName's reads as well as its write: the student first
// reads their own roster entry (loadIdentity) and the name binding
// (taken check), reads joining state fresh, then writes atomically.
async function claim(student, name, { code = makeCode() } = {}) {
  const ownBefore = await get(student, `rooms/${room}/roster/${student.uid}`);
  const takenBefore = await get(student, `rooms/${room}/names/${normalize(name)}`);
  const cfg = (await get(student, `rooms/${room}/config`)).data || {};
  const paths = {
    [`rooms/${room}/names/${normalize(name)}`]: student.uid,
    [`rooms/${room}/codes/${code}`]: student.uid,
    [`rooms/${room}/roster/${student.uid}`]: {
      name, normalized: normalize(name), code, status: "active",
      joinedAt: { ".sv": "timestamp" },
    },
  };
  if (cfg.joining === "admit-one") {
    paths[`rooms/${room}/config/admitSlots`] = (cfg.admitSlots || 0) - 1;
  }
  const res = await db(student, "PATCH", "", paths);
  return { ...res, code, readsOk: ownBefore.ok && takenBefore.ok };
}

// Mirrors reportOnce: one atomic multi-path update with the student
// node and history points together.
async function report(student, name, code, dataOverride = null) {
  const data = dataOverride ||
    { score: 900, pv: 50, sp: 50, status: "running" };
  return db(student, "PATCH", "", {
    [`rooms/${room}/students/${student.uid}`]: {
      code, name, activity: "e2e", schema: 1, seq: 1, t: 1,
      clientTs: Date.now(), serverTs: { ".sv": "timestamp" }, connected: true,
      data, series: { pv: [[0, 50], [1, 50.1]] },
    },
    [`rooms/${room}/history/${student.uid}/pv/0`]: [0, 50],
    [`rooms/${room}/history/${student.uid}/pv/1000`]: [1, 50.1],
  });
}

// Wipes the room completely and verifies it by read-back. Bindings
// are collected from the names/codes nodes themselves, not derived
// from roster entries: an orphaned binding (its roster entry gone)
// must not survive the wipe and contaminate the run. Returns whether
// the room is verifiably empty afterwards.
async function wipeRoom(teacher) {
  const whole = (await get(teacher, `rooms/${room}`)).data || {};
  const paths = {};
  for (const node of ["students", "history", "roster", "config"]) {
    paths[`rooms/${room}/${node}`] = null;
  }
  for (const k of Object.keys(whole.names || {})) {
    paths[`rooms/${room}/names/${k}`] = null;
  }
  for (const k of Object.keys(whole.codes || {})) {
    paths[`rooms/${room}/codes/${k}`] = null;
  }
  if (Object.keys(paths).length) {
    const res = await db(teacher, "PATCH", "", paths);
    if (!res.ok) return false;
  }
  // The verification read must itself succeed: db() maps a failed
  // read to data === null, which would otherwise read as "empty room"
  // and let the run proceed on unverified, possibly dirty state.
  const afterRes = await get(teacher, `rooms/${room}`);
  if (!afterRes.ok) return false;
  const after = afterRes.data;
  return after === null ||
    ["students", "history", "roster", "names", "codes", "config"]
      .every((n) => after[n] == null);
}

async function setConfig(teacher, patch, label) {
  const res = await db(teacher, "PATCH", `rooms/${room}/config`, patch);
  requireSetup(`setup: ${label}`, res.ok);
  const back = (await get(teacher, `rooms/${room}/config`)).data || {};
  requireSetup(`setup verified: ${label}`,
    Object.entries(patch).every(([k, v]) => back[k] === v));
}

// An absence assertion must rest on a SUCCESSFUL read: a failed read
// (5xx, proxy error, unparsable body) also yields data === null in
// db(), and treating it as "absent" would pass checks that establish
// nothing.
const absent = async (user, path) => {
  const r = await get(user, path);
  return r.ok && r.data === null;
};

async function expectNoResidue(teacher, student, name, code, label) {
  const [n, c, r] = await Promise.all([
    absent(teacher, `rooms/${room}/names/${normalize(name)}`),
    absent(teacher, `rooms/${room}/codes/${code}`),
    absent(teacher, `rooms/${room}/roster/${student.uid}`),
  ]);
  check(`${label}: no residue`, n && c && r);
}

let teacher = null;
try {
  teacher = await teacherSignIn();
  requireSetup("teacher sign-in", !!teacher.uid);
  const grant = await get(teacher, `teachers/${teacher.uid}`);
  requireSetup("teacher account holds the teacher grant", grant.data === true,
    "the supplied account is not the room's teacher — aborting");

  // Clean slate (also clears a previous KEEP_ROOM run), joining closed.
  // The wipe is itself a setup step: if it fails or leaves residue,
  // every later result would be measuring leftover state, so abort.
  requireSetup("setup: initial wipe leaves a verifiably empty room",
    await wipeRoom(teacher));
  const seed = await db(teacher, "PUT", `rooms/${room}/config`,
    { joining: "closed", admitSlots: 0, title: "E2E test" });
  requireSetup("setup: seed config (joining closed)", seed.ok);

  const a = await studentSignIn();
  const early = await claim(a, "Nova");
  check("student pre-claim reads succeed (own roster entry, name binding)",
    early.readsOk);
  check("registration denied while joining closed", denied(early),
    denied(early) ? "" : `status ${early.status}`);
  await expectNoResidue(teacher, a, "Nova", early.code, "closed-joining rejection");

  await setConfig(teacher, { joining: "open", admitSlots: 0 }, "open joining");
  const claimA = await claim(a, "Nova");
  requireSetup("student registers while joining open", claimA.ok);
  const [aName, aCode, aEntry] = await Promise.all([
    get(teacher, `rooms/${room}/names/nova`),
    get(teacher, `rooms/${room}/codes/${claimA.code}`),
    get(teacher, `rooms/${room}/roster/${a.uid}`),
  ]);
  check("claim read-back: bindings and roster entry match what was sent",
    aName.data === a.uid && aCode.data === a.uid &&
    aEntry.data?.name === "Nova" && aEntry.data?.code === claimA.code &&
    aEntry.data?.normalized === "nova" && aEntry.data?.status === "active" &&
    typeof aEntry.data?.joinedAt === "number");
  const again = await get(a, `rooms/${room}/roster/${a.uid}`);
  check("registered student reads back own identity (returning-student path)",
    again.ok && again.data?.name === "Nova");

  const b = await studentSignIn();
  const dup = await claim(b, "n o v a");
  check("duplicate name (spacing variant) denied", denied(dup));
  const dupName = await get(teacher, `rooms/${room}/names/nova`);
  check("duplicate rejection: victim's binding intact, claimant got nothing",
    dupName.data === a.uid &&
    await absent(teacher, `rooms/${room}/roster/${b.uid}`));

  check("registered student can report (with history append)",
    (await report(a, "Nova", claimA.code)).ok);
  check("unregistered identity cannot report",
    denied(await report(b, "Nova", claimA.code)));
  check("registered student reporting with a wrong code is denied",
    denied(await report(a, "Nova", "ZZZZZZ")));
  const intact = await get(teacher, `rooms/${room}/students/${a.uid}`);
  check("denied reports left the last good report intact",
    intact.data?.data?.score === 900 && intact.data?.name === "Nova");

  // History surface: prune delete, malformed point, session wipe,
  // teacher read, student read denial.
  const histBefore = await get(teacher, `rooms/${room}/history/${a.uid}/pv`);
  check("history append landed (both points readable by the teacher)",
    histBefore.data && "0" in histBefore.data && "1000" in histBefore.data);
  check("student can prune own history points (ring maintenance)",
    (await db(a, "DELETE", `rooms/${room}/history/${a.uid}/pv/0`)).ok);
  const histAfterPrune = await get(teacher, `rooms/${room}/history/${a.uid}/pv`);
  check("prune removed exactly the pruned point",
    histAfterPrune.data && !("0" in histAfterPrune.data) &&
    "1000" in histAfterPrune.data);
  check("malformed history point is denied",
    denied(await db(a, "PATCH", "", {
      [`rooms/${room}/history/${a.uid}/pv/bad`]: [0],
    })));
  check("teacher can read the history node (console recovery)",
    (await get(teacher, `rooms/${room}/history`)).ok);
  check("student cannot read the history node",
    denied(await get(a, `rooms/${room}/history`)));
  check("student can wipe own history node (session start)",
    (await db(a, "DELETE", `rooms/${room}/history/${a.uid}`)).ok);
  check("history wipe verified by read-back",
    await absent(teacher, `rooms/${room}/history/${a.uid}`));
  check("onDisconnect-shaped partial update (connected only) is allowed",
    (await db(a, "PATCH", `rooms/${room}/students/${a.uid}`,
      { connected: false })).ok);

  const m = await studentSignIn();
  const claimM = await claim(m, "Mary Ann Smith");
  check("multi-separator name registers", claimM.ok,
    claimM.ok ? "" : "rules name/normalized binding still diverges");
  check("multi-separator student can report",
    (await report(m, "Mary Ann Smith", claimM.code)).ok);

  // Display-code collision: B2 tries A's exact code, then a fresh one.
  const b2 = await studentSignIn();
  const collide = await claim(b2, "Comet", { code: claimA.code });
  check("claim with another student's display code is denied", denied(collide));
  const [colNameGone, colRosterGone, colCode] = await Promise.all([
    absent(teacher, `rooms/${room}/names/comet`),
    absent(teacher, `rooms/${room}/roster/${b2.uid}`),
    get(teacher, `rooms/${room}/codes/${claimA.code}`),
  ]);
  check("code-collision rejection: no residue, victim's binding untouched",
    colNameGone && colRosterGone && colCode.data === a.uid);
  const claimB2 = await claim(b2, "Comet");
  check("same student succeeds with a fresh code", claimB2.ok);
  for (const [who, student, claim, name] of [
    ["multi-separator student", m, claimM, "Mary Ann Smith"],
    ["fresh-code student", b2, claimB2, "Comet"],
  ]) {
    const [entry, nameB, codeB] = await Promise.all([
      get(teacher, `rooms/${room}/roster/${student.uid}`),
      get(teacher, `rooms/${room}/names/${normalize(name)}`),
      get(teacher, `rooms/${room}/codes/${claim.code}`),
    ]);
    check(`${who}: bindings and roster read-back match the claim`,
      nameB.data === student.uid && codeB.data === student.uid &&
      entry.data?.name === name && entry.data?.normalized === normalize(name) &&
      entry.data?.code === claim.code && entry.data?.status === "active" &&
      typeof entry.data?.joinedAt === "number");
  }

  // Privilege negatives while joining is open. The attacker is m, a
  // REGISTERED student: with an unregistered actor every denial is
  // equally consistent with "not a student at all", and a rule path
  // that keys on the attacker's own roster presence would pass these
  // checks while wrongly allowing a real student.
  check("registered student cannot open joining themselves",
    denied(await db(m, "PATCH", `rooms/${room}/config`, { joining: "open" })));
  const validPayload = {
    code: claimA.code, name: "Nova", activity: "e2e", schema: 1, seq: 1, t: 1,
    clientTs: Date.now(), serverTs: { ".sv": "timestamp" }, connected: true,
    data: { score: 1 }, series: {},
  };
  check("registered student cannot write another student's report node (full valid payload)",
    denied(await db(m, "PUT", `rooms/${room}/students/${a.uid}`, validPayload)));
  const intactAfterCross = await get(teacher, `rooms/${room}/students/${a.uid}`);
  check("denied cross-student write left the last good report intact",
    intactAfterCross.data?.name === "Nova" &&
    intactAfterCross.data?.data?.score === 900);
  check("registered student cannot delete a name binding",
    denied(await db(m, "DELETE", `rooms/${room}/names/nova`)));
  check("registered student cannot read the whole roster",
    denied(await get(m, `rooms/${room}/roster`)));
  check("registered student cannot read another student's roster entry",
    denied(await get(m, `rooms/${room}/roster/${a.uid}`)));
  check("registered student cannot read another student's report node",
    denied(await get(m, `rooms/${room}/students/${a.uid}`)));
  // The rename payload is internally consistent (name and normalized
  // agree), so only the create-only write grant can deny it: an
  // inconsistent payload would be denied by the validate binding
  // even with a broken grant, and the check would prove nothing.
  check("student cannot modify own roster entry after claiming",
    denied(await db(a, "PATCH", `rooms/${room}/roster/${a.uid}`,
      { name: "Renamed Self", normalized: "renamedself" })));
  check("student cannot delete own roster entry",
    denied(await db(a, "DELETE", `rooms/${room}/roster/${a.uid}`)));
  check("report with an over-length data string is denied",
    denied(await report(a, "Nova", claimA.code,
      { score: 1, note: "x".repeat(200) })));
  const intactAfterMalformed = await get(teacher, `rooms/${room}/students/${a.uid}`);
  check("denied malformed report left the last good report intact",
    intactAfterMalformed.data?.name === "Nova" &&
    intactAfterMalformed.data?.data?.score === 900);
  check("teacher cannot write an invalid joining value (enum validate)",
    denied(await db(teacher, "PATCH", `rooms/${room}/config`, { joining: "bogus" })));
  check("teacher cannot write an out-of-range admitSlots (range validate)",
    denied(await db(teacher, "PATCH", `rooms/${room}/config`, { admitSlots: 500 })));
  check("writes to unknown room children are denied",
    denied(await db(teacher, "PUT", `rooms/${room}/bogus`, 1)));

  await setConfig(teacher, { joining: "closed", admitSlots: 0 }, "lock roster");
  const c = await studentSignIn();
  const locked = await claim(c, "Latecomer");
  check("registration denied after roster lock", denied(locked));
  await expectNoResidue(teacher, c, "Latecomer", locked.code, "locked rejection");

  await setConfig(teacher, { joining: "admit-one", admitSlots: 1 }, "admit one");
  const drainer = await studentSignIn();
  check("bystander cannot drain admitSlots without registering",
    denied(await db(drainer, "PUT", `rooms/${room}/config/admitSlots`, 0)));
  const slotsAfter = (await get(teacher, `rooms/${room}/config`)).data?.admitSlots;
  check("admit slot survives the drain attempt", slotsAfter === 1);

  const claimC = await claim(c, "Latecomer");
  check("admit-one allows the latecomer", claimC.ok);
  const [cEntry, cNameB, cCodeB] = await Promise.all([
    get(teacher, `rooms/${room}/roster/${c.uid}`),
    get(teacher, `rooms/${room}/names/latecomer`),
    get(teacher, `rooms/${room}/codes/${claimC.code}`),
  ]);
  check("admitted student: bindings and roster read-back match the claim",
    cNameB.data === c.uid && cCodeB.data === c.uid &&
    cEntry.data?.name === "Latecomer" && cEntry.data?.normalized === "latecomer" &&
    cEntry.data?.code === claimC.code &&
    cEntry.data?.status === "active" && typeof cEntry.data?.joinedAt === "number");
  const slotsUsed = (await get(teacher, `rooms/${room}/config`)).data?.admitSlots;
  check("admit slot read-back is 0 after the claim", slotsUsed === 0);
  const d = await studentSignIn();
  const second = await claim(d, "Meteor");
  check("admit-one refuses a second registration", denied(second));
  await expectNoResidue(teacher, d, "Meteor", second.code, "second-admission rejection");
  check("admitted student can report", (await report(c, "Latecomer", claimC.code)).ok);

  await setConfig(teacher, { joining: "admit-one", admitSlots: 1 }, "admit one (race)");
  const r1 = await studentSignIn();
  const r2 = await studentSignIn();
  const race = await Promise.all([claim(r1, "Racer One"), claim(r2, "Racer Two")]);
  check("racing claims for one slot: exactly one succeeds",
    race.filter((r) => r.ok).length === 1,
    `got ${race.filter((r) => r.ok).length}`);
  const raceSlots = (await get(teacher, `rooms/${room}/config`)).data?.admitSlots;
  check("race leaves admitSlots at 0", raceSlots === 0);
  const raceLoser = race[0].ok ? { student: r2, claim: race[1], name: "Racer Two" }
    : { student: r1, claim: race[0], name: "Racer One" };
  await expectNoResidue(teacher, raceLoser.student, raceLoser.name,
    raceLoser.claim.code, "race-loser rejection");
  const winner = race[0].ok
    ? { student: r1, claim: race[0], name: "Racer One" }
    : { student: r2, claim: race[1], name: "Racer Two" };
  const [winEntry, winNameB, winCodeB] = await Promise.all([
    get(teacher, `rooms/${room}/roster/${winner.student.uid}`),
    get(teacher, `rooms/${room}/names/${normalize(winner.name)}`),
    get(teacher, `rooms/${room}/codes/${winner.claim.code}`),
  ]);
  check("race winner: bindings and roster read-back match the claim",
    winNameB.data === winner.student.uid && winCodeB.data === winner.student.uid &&
    winEntry.data?.name === winner.name &&
    winEntry.data?.normalized === normalize(winner.name) &&
    winEntry.data?.code === winner.claim.code &&
    winEntry.data?.status === "active" &&
    typeof winEntry.data?.joinedAt === "number");

  // Teacher reads the console depends on.
  check("teacher can read the whole room (Export JSON)",
    (await get(teacher, `rooms/${room}`)).ok);
  check("teacher can read the students node (live board)",
    (await get(teacher, `rooms/${room}/students`)).ok);

  // Teacher deletes Latecomer: bindings must verifiably disappear.
  const del = await db(teacher, "PATCH", "", {
    [`rooms/${room}/roster/${c.uid}`]: null,
    [`rooms/${room}/names/latecomer`]: null,
    [`rooms/${room}/codes/${claimC.code}`]: null,
    [`rooms/${room}/students/${c.uid}`]: null,
    [`rooms/${room}/history/${c.uid}`]: null,
  });
  check("teacher deletes a roster name", del.ok);
  const gone = await Promise.all([
    get(teacher, `rooms/${room}/roster/${c.uid}`),
    get(teacher, `rooms/${room}/names/latecomer`),
    get(teacher, `rooms/${room}/codes/${claimC.code}`),
    get(teacher, `rooms/${room}/students/${c.uid}`),
  ]);
  check("delete removed roster, name, code and report entries",
    gone.every((g) => g.ok && g.data === null));
  check("deleted student can no longer report",
    denied(await report(c, "Latecomer", claimC.code)));

  // Teacher rename onto another student's existing name must be denied.
  const steal = await db(teacher, "PATCH", "", {
    [`rooms/${room}/names/maryannsmith`]: a.uid,
  });
  check("rename onto another student's name binding denied", denied(steal));

  // Teacher renames Nova -> Supernova.
  const ren = await db(teacher, "PATCH", "", {
    [`rooms/${room}/names/nova`]: null,
    [`rooms/${room}/names/supernova`]: a.uid,
    [`rooms/${room}/roster/${a.uid}/name`]: "Supernova",
    [`rooms/${room}/roster/${a.uid}/normalized`]: "supernova",
  });
  check("teacher renames a student", ren.ok);
  check("report under old name denied",
    denied(await report(a, "Nova", claimA.code)));
  check("report under new name accepted",
    (await report(a, "Supernova", claimA.code)).ok);

  const rosterSnap = await get(teacher, `rooms/${room}/roster`);
  const survivors = Object.keys(rosterSnap.data || {});
  const raceWinner = race[0].ok ? r1 : r2;
  check("roster holds exactly the surviving students",
    rosterSnap.ok && survivors.length === 4 &&
    [a.uid, m.uid, b2.uid, raceWinner.uid].every((u) => survivors.includes(u)) &&
    rosterSnap.data[a.uid].name === "Supernova",
    `survivors: ${survivors.length}`);
} catch (err) {
  if (err instanceof Fatal) {
    aborted = true;
    console.log(`Aborted: ${err.message} (setup failure, not a product result)`);
  } else {
    failed++;
    console.log(`FAIL  run aborted by an exception — ${err.message}`);
  }
} finally {
  try {
    if (teacher) {
      if (process.env.KEEP_ROOM === "1") {
        console.log(`KEEP_ROOM=1 — test room left in place: ${room}`);
      } else {
        await wipeRoom(teacher);
        const after = await get(teacher, `rooms/${room}`);
        check("test room cleaned up",
          after.ok && (after.data === null ||
            Object.keys(after.data).length === 0),
          after.ok ? "" : `verification GET failed with status ${after.status}`);
      }
    }
  } catch (err) {
    failed++;
    console.log(`FAIL  cleanup itself failed — ${err.message}`);
  }
  console.log(`\n${passed} passed, ${failed} failed${aborted ? " (run aborted)" : ""}`);
  process.exit(failed ? 1 : 0);
}
