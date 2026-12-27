// Integration test: generic schema, codes, config, export.
// Run: node test/simulate.mjs
import { spawn } from "node:child_process";
import assert from "node:assert";

const PORT = 18788;
const base = `http://127.0.0.1:${PORT}`;
const server = spawn("node", ["local/server.mjs"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), MOETERM_MIN_INTERVAL_MS: "0",
         TEACHER_KEY: "test-key", MOETERM_STATE_FILE: "" },
  stdio: "ignore",
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const post = (path, body, headers = {}) => fetch(`${base}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    if (i > 50) throw new Error("server did not start");
    await sleep(100);
  }

  // Teacher sets room config: sort by a custom field, sparkline on temp
  const cfg = await post("/api/rooms/moeterm/config",
    { title: "CSTR Runaway", sortBy: "margin", sparkKey: "temp", sparkRefKey: "trip",
      fields: ["temp", "coolant", "status"] },
    { "X-Teacher-Key": "test-key" });
  assert.ok(cfg.ok);
  assert.equal((await post("/api/rooms/moeterm/config", { title: "x" })).status, 403);

  // 30 students, arbitrary activity schema, 3 reports each at "1 Hz"
  for (let round = 1; round <= 3; round++) {
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      post("/api/rooms/moeterm/report", {
        id: `student-${String(i).padStart(2, "0")}-uuid`,
        code: `STU${String(i).padStart(3, "0")}`, seq: round,
        activity: "cstr-runaway", schema: 2,
        data: { margin: i * 3 + round, temp: 180 + i, trip: 220,
                coolant: 40 + round, status: "running", nested: { zone: i % 3 } },
        t: round, clientTs: Date.now(), series: { temp: 180 + i + round / 10 },
      })));
    assert.ok(results.every(r => r.ok), "all 30 reports accepted");
  }

  // Code collision: a second student asking for STU000 gets a distinct code
  const collide = await (await post("/api/rooms/moeterm/report", {
    id: "student-99-uuid", code: "STU000", seq: 1, data: { margin: 1 },
  })).json();
  assert.ok(collide.code && collide.code !== "STU000", `collision resolved: ${collide.code}`);

  // Idempotent retry + validation
  const dup = await (await post("/api/rooms/moeterm/report", {
    id: "student-00-uuid", code: "STU000", seq: 3, data: { margin: 9999 },
  })).json();
  assert.equal(dup.duplicate, true);
  assert.equal((await post("/api/rooms/moeterm/report",
    { id: "student-00-uuid", seq: 9, data: { blob: "x".repeat(9000) } })).status, 400);
  assert.equal((await fetch(`${base}/api/rooms/BAD ROOM/leaderboard`)).status, 404);

  const board = await (await fetch(`${base}/api/rooms/moeterm/leaderboard`)).json();
  assert.equal(board.count, 31);
  assert.equal(board.config.title, "CSTR Runaway");
  assert.equal(board.students[0].code, "STU029", "sorted by config sortBy=margin desc");
  assert.equal(board.students[0].series.temp.length, 3, "one series point per report");
  assert.deepEqual(board.students[0].series.temp.map(p => p[0]), [1, 2, 3], "points carry activity time");
  assert.ok(board.students[0].serverTs > 0, "server receive time recorded");
  assert.equal(board.students[0].data.nested.zone, 2, "arbitrary nested data preserved");

  // Export requires teacher key
  assert.equal((await fetch(`${base}/api/rooms/moeterm/export`)).status, 403);
  const exp = await (await fetch(`${base}/api/rooms/moeterm/export`,
    { headers: { "X-Teacher-Key": "test-key" } })).json();
  assert.equal(exp.students.length, 31);

  // WebSocket transport: student report -> ack + projector push, same schema
  const wsBase = base.replace("http", "ws");
  const projector = new WebSocket(`${wsBase}/api/rooms/moeterm/ws?role=projector`);
  const pushes = [];
  projector.addEventListener("message", e => pushes.push(JSON.parse(e.data)));
  await new Promise((res, rej) => { projector.onopen = res; projector.onerror = rej; });
  const student = new WebSocket(`${wsBase}/api/rooms/moeterm/ws?role=student`);
  await new Promise((res, rej) => { student.onopen = res; student.onerror = rej; });
  const ack = new Promise(res => student.addEventListener("message",
    e => { const m = JSON.parse(e.data); if (m.type === "ack") res(m); }));
  student.send(JSON.stringify({
    id: "student-ws-uuid", code: "WS0001", seq: 1, activity: "pid-duel", t: 0.1,
    data: { margin: 5, temp: 190 }, series: { temp: [[0.1, 190]] },
  }));
  assert.equal((await ack).ok, true, "websocket report acked");
  await sleep(300); // broadcast throttle is 100 ms
  assert.ok(pushes.length >= 2, "projector got initial board + push");
  assert.ok(pushes.at(-1).students.some(s => s.code === "WS0001"), "push includes WS student");
  student.close(); projector.close();

  // Reset requires teacher key
  assert.equal((await post("/api/rooms/moeterm/reset", {})).status, 403);
  assert.ok((await post("/api/rooms/moeterm/reset", {}, { "X-Teacher-Key": "test-key" })).ok);
  assert.equal((await (await fetch(`${base}/api/rooms/moeterm/leaderboard`)).json()).count, 0);

  for (const page of ["/projector.html", "/demo.html", "/reporter.js", "/config.js"]) {
    assert.ok((await fetch(base + page)).ok, page);
  }
  console.log("PASS: generic schema, code collision, config, export, reset, validation, static pages");
} finally {
  server.kill();
}
