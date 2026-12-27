#!/usr/bin/env node
// MoeTerm roster end-to-end test against the LIVE Firebase project.
//
// Exercises the exact rules paths the pages use, in a throwaway room
// (never the real classroom room), and cleans up after itself:
//
//   teacher opens joining -> student registers "Nova"
//   duplicate "n o v a" rejected -> registered student can report
//   multi-separator name "Mary Ann Smith" registers
//   teacher locks roster -> new registration rejected
//   admit-one -> exactly one late registration, the next rejected,
//     and two racing claims for one slot -> exactly one success
//   a bystander cannot drain admitSlots without registering
//   teacher deletes a name -> bindings verifiably gone, reports rejected
//   teacher renames -> old name rejected, new name accepted
//   teacher rename onto another student's name -> rejected
//   unregistered identity cannot report at all
//   students cannot touch config, other students, or name bindings
//   malformed report payloads are rejected
//
// Negative checks assert the denial is a rules denial (the REST error
// body says "Permission denied"), not just any failure, and rejected
// claims are followed by residue checks proving nothing was written.
//
// Usage (teacher password stays in your terminal, never in chat):
//   TEACHER_EMAIL=you@example.com TEACHER_PASSWORD='...' \
//     node tests/roster-e2e.mjs
//
// Optional: MOETERM_ROOM=<room> pins the test room name (refused for
// the production room). KEEP_ROOM=1 skips cleanup for diagnosis.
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
const prodRoom = configText.match(/DEFAULT_ROOM\s*=\s*"([^"]+)"/)?.[1];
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
if (prodRoom && room === prodRoom) {
  console.error(`Refusing to run against the production room "${room}".`);
  process.exit(2);
}
console.log(`Test room: ${room} (throwaway; deleted at the end)`);

let passed = 0, failed = 0;
function check(label, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  ok ? passed++ : failed++;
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
// A negative check passes only on an actual rules denial.
const denied = (res) =>
  !res.ok && typeof res.data?.error === "string" &&
  res.data.error.includes("Permission denied");
const get = (user, path) => db(user, "GET", path);

const normalize = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => [...crypto.getRandomValues(new Uint8Array(6))]
  .map((b) => ALPHABET[b % ALPHABET.length]).join("");

// Mirrors the client's claimName: joining state is read fresh, and the
// admit-one decrement is computed from the value just read.
async function claim(student, name) {
  const code = makeCode();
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
  return { ...res, code };
}

// Mirrors the client's reportOnce: one atomic multi-path update with
// the student node and history points together.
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

async function setConfig(teacher, patch, label) {
  const res = await db(teacher, "PATCH", `rooms/${room}/config`, patch);
  check(`setup: ${label}`, res.ok);
  const back = (await get(teacher, `rooms/${room}/config`)).data || {};
  check(`setup verified: ${label}`,
    Object.entries(patch).every(([k, v]) => back[k] === v));
  return res.ok;
}

const teacher = await teacherSignIn();
check("teacher sign-in", !!teacher.uid);
const grant = await get(teacher, `teachers/${teacher.uid}`);
check("teacher account holds the teacher grant", grant.data === true,
  grant.data === true ? "" : "the supplied account is not the room's teacher");

try {
  // Clean slate in the test room, joining closed.
  const seed = await db(teacher, "PUT", `rooms/${room}/config`,
    { joining: "closed", admitSlots: 0, title: "E2E test" });
  check("setup: seed config (joining closed)", seed.ok);

  const a = await studentSignIn();
  check("registration denied while joining closed", denied(await claim(a, "Nova")));
  const residue1 = await get(teacher, `rooms/${room}/names/nova`);
  check("rejected claim left no name binding", residue1.data === null);

  await setConfig(teacher, { joining: "open", admitSlots: 0 }, "open joining");
  const claimA = await claim(a, "Nova");
  check("student registers while joining open", claimA.ok);

  const b = await studentSignIn();
  check("duplicate name (spacing variant) denied",
    denied(await claim(b, "n o v a")));
  const bEntry = await get(teacher, `rooms/${room}/roster/${b.uid}`);
  check("duplicate claim left no roster entry", bEntry.data === null);

  check("registered student can report (with history append)",
    (await report(a, "Nova", claimA.code)).ok);
  check("unregistered identity cannot report",
    denied(await report(b, "Nova", claimA.code)));

  const m = await studentSignIn();
  const claimM = await claim(m, "Mary Ann Smith");
  check("multi-separator name registers", claimM.ok,
    claimM.ok ? "" : "rules recomputation still diverges from the client");
  check("multi-separator student can report",
    (await report(m, "Mary Ann Smith", claimM.code)).ok);

  // Privilege negatives while joining is open.
  check("student cannot open joining themselves",
    denied(await db(b, "PATCH", `rooms/${room}/config`, { joining: "open" })));
  check("student cannot write another student's report node",
    denied(await db(b, "PUT", `rooms/${room}/students/${a.uid}`, { score: 1 })));
  check("student cannot delete a name binding",
    denied(await db(b, "DELETE", `rooms/${room}/names/nova`)));
  check("student cannot read the whole roster",
    denied(await get(b, `rooms/${room}/roster`)));
  check("report with an over-length data string is denied",
    denied(await report(a, "Nova", claimA.code,
      { score: 1, note: "x".repeat(200) })));

  await setConfig(teacher, { joining: "closed", admitSlots: 0 }, "lock roster");
  const c = await studentSignIn();
  check("registration denied after roster lock", denied(await claim(c, "Comet")));

  await setConfig(teacher, { joining: "admit-one", admitSlots: 1 }, "admit one");
  // A bystander who never registers must not be able to drain the slot.
  const drainer = await studentSignIn();
  check("bystander cannot drain admitSlots without registering",
    denied(await db(drainer, "PUT", `rooms/${room}/config/admitSlots`, 0)));
  const slotsAfter = (await get(teacher, `rooms/${room}/config`)).data?.admitSlots;
  check("admit slot survives the drain attempt", slotsAfter === 1);

  const claimC = await claim(c, "Comet");
  check("admit-one allows the latecomer", claimC.ok);
  const d = await studentSignIn();
  check("admit-one refuses a second registration", denied(await claim(d, "Meteor")));
  check("admitted student can report", (await report(c, "Comet", claimC.code)).ok);

  // Two racing claims for a single fresh slot: exactly one may succeed.
  await setConfig(teacher, { joining: "admit-one", admitSlots: 1 }, "admit one (race)");
  const r1 = await studentSignIn();
  const r2 = await studentSignIn();
  const race = await Promise.all([claim(r1, "Racer One"), claim(r2, "Racer Two")]);
  check("racing claims for one slot: exactly one succeeds",
    race.filter((r) => r.ok).length === 1,
    `got ${race.filter((r) => r.ok).length}`);

  // Teacher deletes Comet: bindings must verifiably disappear.
  const del = await db(teacher, "PATCH", "", {
    [`rooms/${room}/roster/${c.uid}`]: null,
    [`rooms/${room}/names/comet`]: null,
    [`rooms/${room}/codes/${claimC.code}`]: null,
    [`rooms/${room}/students/${c.uid}`]: null,
    [`rooms/${room}/history/${c.uid}`]: null,
  });
  check("teacher deletes a roster name", del.ok);
  const gone = await Promise.all([
    get(teacher, `rooms/${room}/roster/${c.uid}`),
    get(teacher, `rooms/${room}/names/comet`),
    get(teacher, `rooms/${room}/codes/${claimC.code}`),
    get(teacher, `rooms/${room}/students/${c.uid}`),
  ]);
  check("delete removed roster, name, code and report entries",
    gone.every((g) => g.data === null));
  check("deleted student can no longer report",
    denied(await report(c, "Comet", claimC.code)));

  // Teacher rename onto another student's existing name must be denied:
  // the binding belongs to Mary Ann Smith's uid, not Nova's.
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
  check("roster holds exactly the surviving students",
    rosterSnap.ok && survivors.length === 3 &&
    survivors.includes(a.uid) && survivors.includes(m.uid) &&
    survivors.some((uid) => rosterSnap.data[uid].name === "Supernova"),
    `survivors: ${survivors.length}`);
} finally {
  if (process.env.KEEP_ROOM === "1") {
    console.log(`KEEP_ROOM=1 — test room left in place: ${room}`);
  } else {
    // No whole-room teacher write exists (an ancestor grant would
    // defeat the per-key binding guards), so cleanup deletes node by
    // node and name/code bindings per key.
    const whole = (await get(teacher, `rooms/${room}`)).data || {};
    const paths = {};
    for (const node of ["students", "history", "roster", "config"]) {
      paths[`rooms/${room}/${node}`] = null;
    }
    for (const r of Object.values(whole.roster || {})) {
      paths[`rooms/${room}/names/${r.normalized}`] = null;
      paths[`rooms/${room}/codes/${r.code}`] = null;
    }
    const cleanup = await db(teacher, "PATCH", "", paths);
    const after = await get(teacher, `rooms/${room}`);
    check("test room cleaned up",
      cleanup.ok && (after.data === null ||
        Object.values(after.data).every((v) => v === null)));
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
