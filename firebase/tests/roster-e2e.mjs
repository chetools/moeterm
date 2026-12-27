#!/usr/bin/env node
// MoeTerm roster end-to-end test against the LIVE Firebase project.
//
// Exercises the exact rules paths the pages use, in a throwaway room
// (never the real classroom room), and cleans up after itself:
//
//   teacher opens joining -> student registers "Nova"
//   duplicate "n o v a" rejected -> registered student can report
//   teacher locks roster -> new registration rejected
//   admit-one -> exactly one late registration, the next rejected
//   teacher deletes a name -> that student's reports rejected
//   teacher renames -> old name rejected, new name accepted
//   unregistered identity cannot report at all
//
// Usage (teacher password stays in your terminal, never in chat):
//   TEACHER_EMAIL=you@example.com TEACHER_PASSWORD='...' \
//     node tests/roster-e2e.mjs
//
// Optional: MOETERM_ROOM=<room> to pin the test room name.
// Requires Node 18+ (global fetch). No dependencies.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
import { existsSync } from "node:fs";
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
  console.error("Could not read apiKey/databaseURL from public/firebase-config.js");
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
const normalize = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => [...crypto.getRandomValues(new Uint8Array(6))]
  .map((b) => ALPHABET[b % ALPHABET.length]).join("");

async function claim(student, name, { admitSlots = null } = {}) {
  const code = makeCode();
  const paths = {
    [`rooms/${room}/names/${normalize(name)}`]: student.uid,
    [`rooms/${room}/codes/${code}`]: student.uid,
    [`rooms/${room}/roster/${student.uid}`]: {
      name, normalized: normalize(name), code, status: "active",
      joinedAt: { ".sv": "timestamp" },
    },
  };
  if (admitSlots !== null) paths[`rooms/${room}/config/admitSlots`] = admitSlots - 1;
  const res = await db(student, "PATCH", "", paths);
  return { ...res, code };
}

async function report(student, name, code) {
  return db(student, "PUT", `rooms/${room}/students/${student.uid}`, {
    code, name, activity: "e2e", schema: 1, seq: 1, t: 1,
    clientTs: Date.now(), serverTs: { ".sv": "timestamp" }, connected: true,
    data: { score: 900, pv: 50, sp: 50, status: "running" },
    series: { pv: [[0, 50], [1, 50.1]] },
  });
}

const teacher = await teacherSignIn();
check("teacher sign-in", !!teacher.uid);

try {
  // Clean slate in the test room, joining closed.
  await db(teacher, "PUT", `rooms/${room}/config`,
    { joining: "closed", admitSlots: 0, title: "E2E test" });

  const a = await studentSignIn();
  const early = await claim(a, "Nova");
  check("registration rejected while joining closed", !early.ok);

  await db(teacher, "PATCH", `rooms/${room}/config`, { joining: "open", admitSlots: 0 });
  const claimA = await claim(a, "Nova");
  check("student registers while joining open", claimA.ok);

  const b = await studentSignIn();
  const dup = await claim(b, "n o v a");
  check("duplicate name (spacing variant) rejected", !dup.ok);

  check("registered student can report",
    (await report(a, "Nova", claimA.code)).ok);
  check("unregistered identity cannot report",
    !(await report(b, "Nova", claimA.code)).ok);

  await db(teacher, "PATCH", `rooms/${room}/config`, { joining: "closed", admitSlots: 0 });
  const c = await studentSignIn();
  check("registration rejected after roster lock", !(await claim(c, "Comet")).ok);

  await db(teacher, "PATCH", `rooms/${room}/config`,
    { joining: "admit-one", admitSlots: 1 });
  const claimC = await claim(c, "Comet", { admitSlots: 1 });
  check("admit-one allows the latecomer", claimC.ok);
  const d = await studentSignIn();
  check("admit-one refuses a second registration",
    !(await claim(d, "Meteor", { admitSlots: 0 })).ok);
  check("admitted student can report", (await report(c, "Comet", claimC.code)).ok);

  // Teacher deletes Comet: reporting must stop immediately.
  const del = await db(teacher, "PATCH", "", {
    [`rooms/${room}/roster/${c.uid}`]: null,
    [`rooms/${room}/names/comet`]: null,
    [`rooms/${room}/codes/${claimC.code}`]: null,
    [`rooms/${room}/students/${c.uid}`]: null,
    [`rooms/${room}/history/${c.uid}`]: null,
  });
  check("teacher deletes a roster name", del.ok);
  check("deleted student can no longer report",
    !(await report(c, "Comet", claimC.code)).ok);

  // Teacher renames Nova -> Supernova.
  const ren = await db(teacher, "PATCH", "", {
    [`rooms/${room}/names/nova`]: null,
    [`rooms/${room}/names/supernova`]: a.uid,
    [`rooms/${room}/roster/${a.uid}/name`]: "Supernova",
    [`rooms/${room}/roster/${a.uid}/normalized`]: "supernova",
  });
  check("teacher renames a student", ren.ok);
  check("report under old name rejected",
    !(await report(a, "Nova", claimA.code)).ok);
  check("report under new name accepted",
    (await report(a, "Supernova", claimA.code)).ok);

  const rosterSnap = await db(teacher, "GET", `rooms/${room}/roster`);
  check("roster holds exactly the surviving student",
    rosterSnap.ok && Object.keys(rosterSnap.data || {}).length === 1);
} finally {
  const cleanup = await db(teacher, "DELETE", `rooms/${room}`);
  check("test room cleaned up", cleanup.ok);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
