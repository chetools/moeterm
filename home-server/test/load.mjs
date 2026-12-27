// Load test at classroom rates. Run: node test/load.mjs [seconds] [hz]
import { spawn } from "node:child_process";
import assert from "node:assert";

const SECONDS = +(process.argv[2] || 12);
const HZ = +(process.argv[3] || 1);
const TICKS = SECONDS * HZ;
const STUDENTS = 30;
const PORT = 18790;
const base = `http://127.0.0.1:${PORT}`;
const server = spawn("node", ["local/server.mjs"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), MOETERM_STATE_FILE: "" }, // default 400 ms rate guard
  stdio: "ignore",
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const latencies = [];
let projectorBytes = 0, projectorPolls = 0;

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    if (i > 50) throw new Error("server did not start");
    await sleep(100);
  }

  const student = async (i) => {
    for (let seq = 1; seq <= TICKS; seq++) {
      const t0 = performance.now();
      const res = await fetch(`${base}/api/rooms/moeterm/report`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: `student-${String(i).padStart(2, "0")}-uuid`,
          code: `STU${String(i).padStart(3, "0")}`, seq, activity: "pid-duel", t: seq / HZ,
          data: { score: 500 + i, pv: 50 + Math.sin(seq + i), sp: 50, valve: 50, status: "running" },
          series: { pv: 50 + Math.sin(seq + i) },
        }),
      });
      latencies.push(performance.now() - t0);
      assert.ok(res.ok, `student ${i} seq ${seq}: HTTP ${res.status}`);
      await sleep(1000 / HZ);
    }
  };
  const projector = async () => {
    for (let s = 0; s < TICKS; s++) {
      const res = await fetch(`${base}/api/rooms/moeterm/leaderboard`);
      projectorBytes += (await res.text()).length;
      projectorPolls += 1;
      await sleep(1000 / HZ);
    }
  };

  const t0 = Date.now();
  await Promise.all([...Array.from({ length: STUDENTS }, (_, i) => student(i)), projector()]);
  const wallS = (Date.now() - t0) / 1000;

  const board = await (await fetch(`${base}/api/rooms/moeterm/leaderboard`)).json();
  assert.equal(board.count, STUDENTS);
  assert.equal(board.students[0].series.pv.length, Math.min(TICKS, 240));

  latencies.sort((a, b) => a - b);
  const pct = p => latencies[Math.floor(latencies.length * p)].toFixed(1);
  console.log(
    `PASS: ${STUDENTS} students x ${TICKS} reports (${HZ} Hz) + ${projectorPolls} projector polls ` +
    `in ${wallS.toFixed(1)}s | POST latency p50 ${pct(0.5)}ms p95 ${pct(0.95)}ms max ${latencies.at(-1).toFixed(1)}ms | ` +
    `leaderboard payload avg ${(projectorBytes / projectorPolls / 1024).toFixed(1)} KB`);
} finally {
  server.kill();
}
