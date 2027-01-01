#!/usr/bin/env python3
"""Unit 300 Distillation difficulty simulation.

Defaults = UNIT300-SPEC.md frozen parameters (keep in sync; spec S9).
Reconciled plant (spec S1): 2x2 FOPDT process channels about
reflux 35 %, steam 38 %, top 76 C, bottom 104 C.
  gains C/valve%  K = [[-0.20, +0.18], [-0.15, +0.22]]  (rows top/bot,
  cols reflux/steam), tau = [[12, 18], [22, 14]] s,
  channel deadtime theta = [[2, 5], [7, 3]] s (composition/transport
  fronts in the column, NOT valve deadtime).
Valve package (workshop standard): demand -> 3 x 0.55 s lags in
series (pure-S actuator lag) -> 10 %/s stem slew, clamp 0..100.
This replaces the visual mock's 1 s actuator lag; channel dynamics
unchanged from the mock.
Load: lagged (tau 8 s) (stemR+stemS)/175*100 % of flood.
Schedule (all heats, density amendment 2026-12-28): SP top 76->74,
bottom 104->106 at STEP_T, reverse 76/104 at REV_T=68, extra shallow
purity 75/105 at EXTRA_T=98, heat length DUR; instants jittered +-4 s
(manual runs; AUTO defaults at nominal instants). Manual valves
locked until the first step instant (spec S2, anti-anticipation).
Score: top 500 - A*softIAE_top, bottom 500 - A*softIAE_bot, each
floored at 0, soft band +-0.5 C, A = SCORE_A pts/(C*s). Trips show
no total; for ranking comparison here a trip is charged remaining
time at its trip-instant error rate (labelled rankScore), so rushing
to a trip cannot bank points. Standings proper use place points +
survival ordering (spec S4), not this scalar.
Trips: top > 82, bottom < 98 or > 112, load > 100 for 5 s
(flooding), load < 30 for 5 s (weeping).
"""
import math, os, random, statistics, sys
from concurrent.futures import ProcessPoolExecutor
# Block-parallel Monte Carlo (2026-12-28): each Monte Carlo block has
# its own seed, so blocks run in a process pool and results are
# collected in order -- output bit-identical to serial (benchmarked
# 52.2 s -> 11.4 s on nvidia4060). Deterministic sections stay serial.
# Set MOETERM_SIM_WORKERS=1 to force serial.
def _workers():
    return int(os.environ.get("MOETERM_SIM_WORKERS", "0")) or min(8, os.cpu_count() or 1)
def _map_blocks(fn, items):
    w = _workers()
    if w <= 1 or len(items) <= 1: return [fn(x) for x in items]
    with ProcessPoolExecutor(max_workers=w) as ex: return list(ex.map(fn, items))

# --- frozen parameters (spec) ---
K = [[-0.20, 0.18], [-0.15, 0.22]]       # C per valve %
TAU = [[12.0, 18.0], [22.0, 14.0]]       # s
THETA = [[2.0, 5.0], [7.0, 3.0]]         # s channel deadtime
R0, S0, TT0, TB0 = 35.0, 38.0, 76.0, 104.0
DUR, STEP_T, REV_T, EXTRA_T = 130.0, 10.0, 68.0, 98.0
SCORE_A = 3.2                            # pts per C*s soft IAE, each end
BAND = 0.5                               # C soft band
LAG_TAU, SLEW = 0.55, 10.0               # actuator: 3 lags, %/s stem
LOAD_TAU, LOAD_DEN = 8.0, 175.0
DT = 0.05
PAIRED = [(5.0, 18.0), (5.3, 22.0)]      # TIC-301 (rev), TIC-302 Kc/tauI
DECOUP_KC, DECOUP_TI = 0.80, 20.0        # virtual-demand PI, both loops
RGA = 1.0 / (1.0 - (K[0][1] * K[1][0]) / (K[0][0] * K[1][1]))

def kinv(m):
    det = m[0][0] * m[1][1] - m[0][1] * m[1][0]
    return [[m[1][1] / det, -m[0][1] / det],
            [-m[1][0] / det, m[0][0] / det]], det

KINV, DET = kinv(K)

def ss_valves(sp_top, sp_bot):
    d = [sp_top - TT0, sp_bot - TB0]
    return (R0 + KINV[0][0] * d[0] + KINV[0][1] * d[1],
            S0 + KINV[1][0] * d[0] + KINV[1][1] * d[1])

def sps(t, step_t, rev_t, extra_t=EXTRA_T):
    if t < step_t: return TT0, TB0
    if t < rev_t: return 74.0, 106.0
    if t < extra_t: return TT0, TB0
    return 75.0, 105.0

class Plant:
    def __init__(self):
        self.dem = [R0, S0]              # demand %
        self.lag = [[R0] * 3, [S0] * 3]  # actuator lag states
        self.stem = [R0, S0]             # actual stem %
        self.x = [[0.0, 0.0], [0.0, 0.0]]  # channel deviation states C
        self.buf = [[ [0.0] * int(round(THETA[i][j] / DT))
                      for j in range(2)] for i in range(2)]
        self.load = (R0 + S0) / LOAD_DEN * 100.0
        self.travel = 0.0
    @property
    def top(self): return TT0 + self.x[0][0] + self.x[0][1]
    @property
    def bot(self): return TB0 + self.x[1][0] + self.x[1][1]
    def step(self, dt=DT):
        a = 1 - math.exp(-dt / LAG_TAU)
        for v in range(2):
            inp = max(0.0, min(100.0, self.dem[v]))
            for j in range(3):
                self.lag[v][j] += (inp - self.lag[v][j]) * a
                inp = self.lag[v][j]
            m = SLEW * dt
            new = self.stem[v] + max(-m, min(m, self.lag[v][2] - self.stem[v]))
            self.travel += abs(new - self.stem[v])
            self.stem[v] = new
        u = [self.stem[0] - R0, self.stem[1] - S0]
        for i in range(2):
            for j in range(2):
                self.buf[i][j].append(u[j])
                ud = self.buf[i][j].pop(0)
                self.x[i][j] += (K[i][j] * ud - self.x[i][j]) * dt / TAU[i][j]
        raw = (self.stem[0] + self.stem[1]) / LOAD_DEN * 100.0
        self.load += (raw - self.load) * dt / LOAD_TAU

class PI:
    """OP = bias + sign*Kc*(e + int/tauI); conditional integration:
    integral frozen when OP saturated (position) and e pushes
    further, or when demand-stem gap > 5 pts and e pushes demand
    further from stem (rate saturation treated like position)."""
    def __init__(self, bias, kc, ti, sign, lo=0.0, hi=100.0):
        self.bias, self.kc, self.ti, self.sign = bias, kc, ti, sign
        self.lo, self.hi, self.int = lo, hi, 0.0
    def step(self, e, stem=None, dt=DT):
        op_u = self.bias + self.sign * self.kc * (e + self.int / self.ti)
        op = max(self.lo, min(self.hi, op_u))
        push = self.sign * e  # direction integral would move OP
        sat = (op >= self.hi and push > 0) or (op <= self.lo and push < 0)
        rate_sat = False
        if stem is not None and abs(op - stem) > 5.0:
            rate_sat = (op > stem and push > 0) or (op < stem and push < 0)
        if not sat and not rate_sat:
            self.int += e * dt
        return op

def run(controller, rng=None, jitter=False, join_t=0.0):
    """controller(t, plant, sp_top, sp_bot) -> (demR, demS) or None
    to hold previous demand. Manual lock until first step is the
    controller's/spec's business; helpers below enforce it."""
    step_t, rev_t, extra_t = STEP_T, REV_T, EXTRA_T
    if jitter and rng is not None:
        step_t += rng.uniform(-4, 4); rev_t += rng.uniform(-4, 4)
        extra_t += rng.uniform(-4, 4)
    p = Plant(); t = 0.0
    soft = [0.0, 0.0]; cause = None; trip_t = None
    flood_t = weep_t = 0.0; peak_load = p.load; min_load = p.load
    # late-entry retroactive charge: as if PV stayed at start values
    if join_t > 0:
        tt = 0.0
        while tt < join_t:
            sp = sps(tt + DT / 2, step_t, rev_t, extra_t)
            soft[0] += max(0, abs(TT0 - sp[0]) - BAND) * DT
            soft[1] += max(0, abs(TB0 - sp[1]) - BAND) * DT
            tt += DT
        t = join_t
    sp_top, sp_bot = sps(t, step_t, rev_t, extra_t)
    while t < DUR - 1e-9:
        sp_top, sp_bot = sps(t + DT / 2, step_t, rev_t, extra_t)  # midpoint SP
        dem = controller(t, p, sp_top, sp_bot, step_t, rev_t)
        if dem is not None:
            p.dem = [max(0.0, min(100.0, dem[0])),
                     max(0.0, min(100.0, dem[1]))]
        p.step()
        soft[0] += max(0, abs(p.top - sp_top) - BAND) * DT
        soft[1] += max(0, abs(p.bot - sp_bot) - BAND) * DT
        peak_load = max(peak_load, p.load); min_load = min(min_load, p.load)
        flood_t = flood_t + DT if p.load > 100 else 0.0
        weep_t = weep_t + DT if p.load < 30 else 0.0
        t += DT
        if p.top > 82: cause = "top-high"
        elif p.bot > 112: cause = "bottom-high"
        elif p.bot < 98: cause = "bottom-low"
        elif flood_t >= 5: cause = "flooding"
        elif weep_t >= 5: cause = "weeping"
        if cause:
            trip_t = t; break
    sub = [max(0.0, 500 - SCORE_A * soft[0]),
           max(0.0, 500 - SCORE_A * soft[1])]
    rank_soft = list(soft)
    if cause:  # remaining-time charge at trip error rate (ranking only)
        rem = DUR - t
        rank_soft[0] += rem * max(0, abs(p.top - sp_top) - BAND)
        rank_soft[1] += rem * max(0, abs(p.bot - sp_bot) - BAND)
    rank = sum(max(0.0, 500 - SCORE_A * s) for s in rank_soft)
    return dict(score=sum(sub), sub=sub, soft=soft, rank=rank,
                cause=cause, survived=trip_t if cause else DUR,
                travel=p.travel, peak_load=peak_load, min_load=min_load,
                top=p.top, bot=p.bot)

# --- manual human strategies ---
# One cursor: at most one valve moved per adjustment interval.
# 'coord' thinkers solve both valve targets (with gain-estimation
# error); 'paired' thinkers set reflux from top error and steam
# from bottom error only (the interaction trap), with a partial
# feedforward guess that both valves must rise for the purity move.
MANUAL = [
 dict(name="gamer-coord", mode="coord", react=1.5, react_sd=0.6, adj=0.8,
      gain=0.85, cap=20, est=0.05, noise=1.0, lapse=0.03, fb=0.45,
      pdelay=1.0, perr=0.10, confuse=0.02),
 dict(name="typical-nudge", mode="nudge", react=3.0, react_sd=1.0, adj=2.4,
      gain=0.35, cap=10, est=0.15, noise=1.5, lapse=0.09, fb=0.25, ff=0.35,
      pdelay=2.5, perr=0.25, confuse=0.08),
 dict(name="cautious-nudge", mode="nudge", react=4.2, react_sd=1.5, adj=3.8,
      gain=0.22, cap=7, est=0.20, noise=1.0, lapse=0.16, fb=0.22, ff=0.18,
      pdelay=3.0, perr=0.20, confuse=0.05),
]

def manual_controller(spec, rng):
    # per-student gain-estimation error, fixed for the heat
    kest = [[K[i][j] * (1 + rng.gauss(0, spec["est"])) for j in range(2)]
            for i in range(2)]
    kinv_est, _ = kinv(kest)
    st = dict(next_adj=0.0, react_until=None, last_sp=None, turn=0,
              dem=[R0, S0], hist=[])
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        st["hist"].append((t, p.top, p.bot))
        if len(st["hist"]) > 400:
            del st["hist"][:200]
        if t < step_t:
            return (R0, S0)  # valves locked until first step (spec S2)
        sp = (sp_top, sp_bot)
        if st["last_sp"] != sp:
            st["last_sp"] = sp; st["ff_done"] = False
            st["react_until"] = t + max(0.3, rng.gauss(spec["react"],
                                                       spec["react_sd"]))
        if t < st["react_until"] or t < st["next_adj"]:
            return tuple(st["dem"])
        st["next_adj"] = t + spec["adj"] * rng.uniform(0.7, 1.4)
        if rng.random() < spec["lapse"]:
            return tuple(st["dem"])
        # perceived PV: delayed snapshot + reading error
        td = t - spec.get("pdelay", 0.0)
        pv = [h for h in st["hist"] if h[0] <= td]
        _, ptop, pbot = pv[-1] if pv else (t, p.top, p.bot)
        e = [sp_top - ptop + rng.gauss(0, spec.get("perr", 0.15)),
             sp_bot - pbot + rng.gauss(0, spec.get("perr", 0.15))]
        if spec["mode"] == "coord":
            d = [sp_top - TT0, sp_bot - TB0]
            tgt = [R0 + kinv_est[0][0] * d[0] + kinv_est[0][1] * d[1],
                   S0 + kinv_est[1][0] * d[0] + kinv_est[1][1] * d[1]]
            # feedback trim through estimated inverse
            tgt[0] += spec["fb"] * (kinv_est[0][0] * e[0] +
                                    kinv_est[0][1] * e[1])
            tgt[1] += spec["fb"] * (kinv_est[1][0] * e[0] +
                                    kinv_est[1][1] * e[1])
            if p.load > 88:  # gamer watches load gauge and brakes
                tot = sum(tgt)
                if tot > 168:
                    tgt = [x - (tot - 168) / 2 for x in tgt]
        elif spec["mode"] == "nudge":
            # nudge-and-hold (integral human): initial feedforward
            # jump, then incremental nudges that hold position
            if not st.get("ff_done"):
                st["ff_done"] = True
                ss = ss_valves(sp_top, sp_bot)
                st["dem"] = [st["dem"][0] + spec["ff"] * (ss[0] - st["dem"][0]),
                             st["dem"][1] + spec["ff"] * (ss[1] - st["dem"][1])]
                return tuple(st["dem"])
            need = [-e[0] / 0.20, e[1] / 0.22]
            v = 0 if abs(need[0]) >= abs(need[1]) else 1
            if rng.random() < spec.get("confuse", 0.0):
                v = 1 - v
            if abs(e[v]) < 0.25:
                return tuple(st["dem"])
            delta = max(-spec["cap"], min(spec["cap"],
                                          spec["gain"] * need[v]))
            st["dem"][v] = max(0.0, min(100.0, st["dem"][v] + delta +
                                        rng.gauss(0, spec["noise"])))
            return tuple(st["dem"])
        else:  # paired: each valve from its own temperature only
            ss = ss_valves(sp_top, sp_bot)
            tgt = [R0 + spec["ff"] * (ss[0] - R0) - spec["fb"] * e[0] / 0.20,
                   S0 + spec["ff"] * (ss[1] - S0) + spec["fb"] * e[1] / 0.22]
        # move ONE valve: the one furthest from its target
        gaps = [tgt[0] - st["dem"][0], tgt[1] - st["dem"][1]]
        v = 0 if abs(gaps[0]) >= abs(gaps[1]) else 1
        if rng.random() < spec.get("confuse", 0.0):
            v = 1 - v  # moves the wrong valve
        move = max(-spec["cap"], min(spec["cap"],
                                     spec["gain"] * gaps[v]))
        st["dem"][v] = max(0.0, min(100.0,
                                    st["dem"][v] + move +
                                    rng.gauss(0, spec["noise"])))
        return tuple(st["dem"])
    return ctl

def fixed_controller(dem_after_step, lock=True):
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        if lock and t < step_t: return (R0, S0)
        return dem_after_step
    return ctl

def bangbang_controller():
    st = dict(next_adj=0.0, dem=[R0, S0])
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        if t < step_t: return (R0, S0)
        if t >= st["next_adj"]:
            st["next_adj"] = t + 2.0
            st["dem"] = [100.0 if p.top > sp_top else 0.0,
                         100.0 if p.bot < sp_bot else 0.0]
        return tuple(st["dem"])
    return ctl

def one_valve_controller(which):
    # honest paired thinker who only ever moves one valve
    spec = dict(MANUAL[1]); spec["adj"] = 1.3
    def make(rng):
        base = manual_controller(spec, rng)
        def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
            dem = list(base(t, p, sp_top, sp_bot, step_t, rev_t))
            dem[1 - which] = (R0, S0)[1 - which]
            return tuple(dem)
        return ctl
    return make

# --- AUTO controllers ---
def paired_controller(kc_scale=1.0, ti_scale=1.0):
    tic = [PI(R0, PAIRED[0][0] * kc_scale, PAIRED[0][1] * ti_scale, -1),
           PI(S0, PAIRED[1][0] * kc_scale, PAIRED[1][1] * ti_scale, +1)]
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        return (tic[0].step(sp_top - p.top, stem=p.stem[0]),
                tic[1].step(sp_bot - p.bot, stem=p.stem[1]))
    return ctl

def paired_controller_abs(kc1, ti1, kc2, ti2):
    tic = [PI(R0, kc1, ti1, -1), PI(S0, kc2, ti2, +1)]
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        return (tic[0].step(sp_top - p.top, stem=p.stem[0]),
                tic[1].step(sp_bot - p.bot, stem=p.stem[1]))
    return ctl

def decoupled_controller(matrix, kc=DECOUP_KC, ti=DECOUP_TI):
    minv, _ = kinv(matrix)
    tic = [PI(0.0, kc, ti, +1, -10, 10), PI(0.0, kc, ti, +1, -10, 10)]
    def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
        e = [sp_top - p.top, sp_bot - p.bot]
        # peek allocation to decide integral freeze (spec S5)
        v_peek = [tic[i].bias + tic[i].kc * (e[i] + tic[i].int / tic[i].ti)
                  for i in range(2)]
        dem_peek = [R0 + minv[0][0] * v_peek[0] + minv[0][1] * v_peek[1],
                    S0 + minv[1][0] * v_peek[0] + minv[1][1] * v_peek[1]]
        v = []
        for i in range(2):
            # freeze if either allocated valve clamped and this
            # loop's error drives its demand further into clamp
            freeze = False
            for j in range(2):
                if dem_peek[j] > 100 and minv[j][i] * e[i] > 0:
                    freeze = True
                if dem_peek[j] < 0 and minv[j][i] * e[i] < 0:
                    freeze = True
            saved = tic[i].int
            v.append(tic[i].step(e[i]))
            if freeze:
                tic[i].int = saved
        return (R0 + minv[0][0] * v[0] + minv[0][1] * v[1],
                S0 + minv[1][0] * v[0] + minv[1][1] * v[1])
    return ctl

def guardrail(matrix):
    """Spec S3 guardrails: clamp magnitudes, temper cross-terms if
    near-singular. Returns (matrix_used, intervened_flag)."""
    m = [[matrix[i][j] for j in range(2)] for i in range(2)]
    flag = False
    signs = [[-1, 1], [-1, 1]]
    for i in range(2):
        for j in range(2):
            mag = abs(m[i][j])
            clamped = max(0.05, min(0.45, mag))
            if clamped != mag or (m[i][j] * signs[i][j] < 0):
                flag = True
            m[i][j] = signs[i][j] * clamped
    # determinant of true matrix is -0.017; require |det| >= 0.008
    for _ in range(50):
        det = m[0][0] * m[1][1] - m[0][1] * m[1][0]
        if abs(det) >= 0.008 and det < 0:
            break
        m[0][1] *= 0.9; m[1][0] *= 0.9; flag = True
    # diagonal floor edge: tempering alone cannot reach |det| if
    # diagonals are tiny; raise diagonal magnitudes (cap 0.45)
    for _ in range(100):
        det = m[0][0] * m[1][1] - m[0][1] * m[1][0]
        if abs(det) >= 0.008 and det < 0:
            break
        m[0][0] = -min(0.45, abs(m[0][0]) * 1.1)
        m[1][1] = min(0.45, abs(m[1][1]) * 1.1)
        flag = True
    # allocation-coefficient cap: |Kinv| entries <= 20 (spec S3)
    for _ in range(100):
        minv, _ = kinv(m)
        if max(abs(minv[i][j]) for i in range(2) for j in range(2)) <= 20:
            break
        m[0][1] *= 0.95; m[1][0] *= 0.95
        m[0][0] = -min(0.45, abs(m[0][0]) * 1.05)
        m[1][1] = min(0.45, abs(m[1][1]) * 1.05)
        flag = True
    return m, flag

def measured_matrix(rng, rel_sd, bias):
    m = [[K[i][j] * (1 + bias + rng.gauss(0, rel_sd)) for j in range(2)]
         for i in range(2)]
    # student rounds entries to 2 dp as entered
    return [[round(m[i][j], 2) for j in range(2)] for i in range(2)]

def summarise(name, results):
    scores = sorted(r["rank"] for r in results)
    n = len(results)
    med = statistics.median(scores)
    p10 = scores[int(0.10 * n)]; p90 = scores[min(n - 1, int(0.90 * n))]
    trips = {}
    for r in results:
        if r["cause"]: trips[r["cause"]] = trips.get(r["cause"], 0) + 1
    trip_str = ", ".join(f"{c} {100*v/n:.1f}%" for c, v in
                         sorted(trips.items())) or "none"
    return (f"{name:34s} n={n:4d} rankScore med {med:6.0f} "
            f"p10 {p10:6.0f} p90 {p90:6.0f}  trips: {trip_str}")

def _mc_block(task):
    """One independently-seeded Monte Carlo block -> summary text.
    Seeds and rng consumption exactly as the serial version."""
    kind, n = task[0], task[1]
    if kind == "manual":
        i = task[2]; spec = MANUAL[i]
        rng = random.Random(3000 + i)
        res = [run(manual_controller(spec, rng), rng, jitter=True)
               for _ in range(n)]
        return summarise(spec["name"], res)
    if kind == "fixed":
        _, _, seed, name, dem, lock = task
        rng = random.Random(seed)
        res = [run(fixed_controller(dem, lock=lock), rng, jitter=True)
               for _ in range(n)]
        return summarise(name, res)
    if kind == "one_valve":
        which = task[2]
        rng = random.Random(3110 + which)
        make = one_valve_controller(which)
        res = [run(make(rng), rng, jitter=True) for _ in range(n)]
        return summarise("reflux-only" if which == 0 else "steam-only", res)
    if kind == "bangbang":
        rng = random.Random(3120)
        res = [run(bangbang_controller(), rng, jitter=True)
               for _ in range(n)]
        return summarise("bang-bang 0/100", res)
    if kind == "late_join":
        rng = random.Random(3160); spec = MANUAL[1]
        res = [run(manual_controller(spec, rng), rng, jitter=False,
                   join_t=80.0) for _ in range(n)]
        return summarise("late-join t=80 then typical", res)
    if kind == "anticipate_return":
        ss = ss_valves(74.0, 106.0)
        def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
            return ss if t < REV_T else (R0, S0)
        rng = random.Random(3180)
        res = [run(ctl, rng, jitter=True) for _ in range(n)]
        return summarise("anticipate+return (UNLOCKED)", res)
    if kind == "park":
        _, _, seed, name, rv, sv = task
        def ctl(t, p, sp_top, sp_bot, step_t, rev_t):
            if t < step_t: return (R0, S0)
            return (rv, sv) if t < REV_T else (R0, S0)
        rng = random.Random(seed)
        res = [run(ctl, rng, jitter=True) for _ in range(n)]
        return summarise(name, res)
    if kind == "measured":
        _, _, name, rel_sd, bias = task
        rng = random.Random(3200)
        res, intervened = [], 0
        for _ in range(n):
            m, flag = guardrail(measured_matrix(rng, rel_sd, bias))
            intervened += flag
            res.append(run(decoupled_controller(m), rng))
        return (summarise(name, res) + "\n" +
                f"{'':34s} guardrail intervened in "
                f"{100*intervened/n:.1f}% of matrices")
    raise ValueError(kind)

def main():
    n = 400
    # Precompute every Monte Carlo block (parallel; identical output),
    # then print sections in the original order interleaved with the
    # deterministic sections below.
    ss_mc = ss_valves(74.0, 106.0)
    _tasks = {
        "manual0": ("manual", n, 0), "manual1": ("manual", n, 1),
        "manual2": ("manual", n, 2),
        "do_nothing": ("fixed", n, 3100, "do-nothing", (R0, S0), True),
        "reflux_only": ("one_valve", n, 0),
        "steam_only": ("one_valve", n, 1),
        "bangbang": ("bangbang", n),
        "park_low": ("fixed", n, 3130, "park-low 20/20 (weeping corner)", (20.0, 20.0), True),
        "slam": ("fixed", n, 3140, "slam-both 96/94 (flooding)", (96.0, 94.0), True),
        "greedy": ("fixed", n, 3150, "greedy ss+10/+10 (92/89)", (92.0, 89.0), True),
        "late_join": ("late_join", n),
        "anticipate": ("fixed", n, 3170, "anticipate ss from t=0 (UNLOCKED)", ss_mc, False),
        "anticipate_return": ("anticipate_return", n),
        "park_compromise": ("park", n, 3190, "park-compromise 65/63 + return", 65.0, 63.0),
        "token_move": ("park", n, 3195, "token-move 38/41 + return", 38.0, 41.0),
        "measured_careful": ("measured", n, "measured, careful (sd 5%, bias -4%)", 0.05, -0.04),
        "measured_typical": ("measured", n, "measured, typical (sd 10%, bias -6%)", 0.10, -0.06),
        "measured_sloppy": ("measured", n, "measured, sloppy (sd 20%, bias -10%)", 0.20, -0.10),
    }
    _keys = list(_tasks)
    MC = dict(zip(_keys, _map_blocks(_mc_block, [_tasks[k] for k in _keys])))
    print("Unit 300 difficulty simulation (defaults = UNIT300-SPEC.md)")
    ss = ss_valves(74.0, 106.0)
    print(f"RGA lambda = {RGA:.2f}; det K = {DET:.3f}; "
          f"Kinv = [[{KINV[0][0]:.1f},{KINV[0][1]:.1f}],"
          f"[{KINV[1][0]:.1f},{KINV[1][1]:.1f}]]")
    print(f"Steady-state valves at 74/106 C: reflux {ss[0]:.1f} %, "
          f"steam {ss[1]:.1f} %, sum {sum(ss):.1f}, "
          f"load {sum(ss)/LOAD_DEN*100:.1f} % of flood "
          f"(flood sum {LOAD_DEN:.0f}, margin {LOAD_DEN-sum(ss):.1f} pts)")
    print(f"Heat {DUR:.0f} s, step {STEP_T:.0f} s, reverse {REV_T:.0f} s, "
          f"extra {EXTRA_T:.0f} s, "
          f"score A={SCORE_A} pts/(C*s) each end, band +-{BAND} C")
    print()
    print("== Manual Heat 1 (jittered step instants, valves locked "
          "until first step) ==")
    for k in ("manual0", "manual1", "manual2"):
        print(MC[k])
    print()
    print("== Degenerate strategies ==")
    for k in ("do_nothing", "reflux_only", "steam_only", "bangbang",
              "park_low", "slam", "greedy", "late_join", "anticipate",
              "anticipate_return", "park_compromise", "token_move"):
        print(MC[k])
    print()
    print("== AUTO defaults (nominal step instants, identical targets) ==")
    for nm, ctl in [
            ("paired fighting (Heat 2 default)", paired_controller()),
            ("paired detuned Kc/lambda", paired_controller(1.0 / RGA)),
            ("decoupled, true matrix", decoupled_controller(K))]:
        r = run(ctl)
        print(f"{nm:34s} score {r['score']:6.0f} "
              f"(top {r['sub'][0]:.0f} + bot {r['sub'][1]:.0f}; "
              f"softIAE {r['soft'][0]:.0f}+{r['soft'][1]:.0f} C*s; "
              f"peak load {r['peak_load']:.0f} %; "
              f"cause {r['cause'] or 'finisher'})")
    print()
    print("== Decoupled on student-measured matrix (Heat 3) ==")
    for k in ("measured_careful", "measured_typical", "measured_sloppy"):
        print(MC[k])
    fb, _ = guardrail([[-0.15, 0.05], [-0.05, 0.15]])
    r = run(decoupled_controller(fb))
    print(f"{'fallback matrix (did not measure)':34s} score "
          f"{r['score']:6.0f} cause {r['cause'] or 'finisher'}")
    print()
    print("== Tuning corners / interior optimum ==")
    for nm, ctl in [
            ("paired corner Kc 15, tauI 3 (slider max/min)",
             paired_controller_abs(15.0, 3.0, 15.0, 3.0)),
            ("paired Kc x0.3 (over-detuned)", paired_controller(0.3)),
            ("decoupled Kc 1.5 max, tauI 5",
             decoupled_controller(K, kc=1.5, ti=5.0)),
            ("decoupled corner Kc 1.5, tauI 3",
             decoupled_controller(K, kc=1.5, ti=3.0)),
            ("decoupled Kc 0.2 (timid)", decoupled_controller(K, kc=0.2))]:
        r = run(ctl)
        print(f"{nm:34s} score {r['score']:6.0f} rank {r['rank']:6.0f} "
              f"cause {r['cause'] or 'finisher'} "
              f"peak load {r['peak_load']:.0f} %")
    print("paired Kc-scale grid (tauI as mocked):")
    for ks in [0.25, 0.39, 0.55, 0.75, 1.0, 1.4, 2.0, 2.4, 3.0]:
        r = run(paired_controller(ks))
        print(f"  Kc x{ks:<5} score {r['score']:6.0f} "
              f"cause {r['cause'] or 'finisher'}")
    print("paired asymmetric 2-D tuning search (slider box):")
    best = (0, None)
    for kc1 in [5.0, 8.0, 11.0, 14.0]:
        for ti1 in [6.0, 10.0, 18.0]:
            for kc2 in [5.3, 8.0, 11.0]:
                for ti2 in [8.0, 14.0, 22.0]:
                    r = run(paired_controller_abs(kc1, ti1, kc2, ti2))
                    if r["score"] > best[0]:
                        best = (r["score"], (kc1, ti1, kc2, ti2))
    print(f"  best paired tuning {best[1]} score {best[0]:.0f}")
    print("decoupled Kc grid (tauI 20):")
    for kc in [0.3, 0.5, 0.65, 0.8, 1.0, 1.2, 1.5]:
        r = run(decoupled_controller(K, kc=kc))
        print(f"  Kc {kc:<5} score {r['score']:6.0f} "
              f"cause {r['cause'] or 'finisher'}")
    print()
    print("== Exact step-test record-time matrices (no reading error) ==")
    for t_rec in [45, 60, 75, 90]:
        m = [[0.0, 0.0], [0.0, 0.0]]
        for i in range(2):
            for j in range(2):
                teff = max(0.0, t_rec - THETA[i][j] - 1.65)
                frac = 1 - math.exp(-teff / TAU[i][j])
                m[i][j] = round(K[i][j] * frac, 2)
        mg, _ = guardrail(m)
        r = run(decoupled_controller(mg))
        print(f"  record both tests at {t_rec} s: matrix {m} "
              f"Heat 3 score {r['score']:.0f}")
    print()
    print("== Step-test settling evidence (spec S3) ==")
    # +20 pt step on one valve from start; fraction of final delta
    # reached at record times, per channel (analytic FOPDT+actuator
    # approx: channel only, actuator adds ~1.6 s effective lag)
    for v, nm in [(0, "reflux +20"), (1, "steam +20")]:
        for t_rec in [45, 60, 75, 90]:
            fr = []
            for i in range(2):
                teff = max(0.0, t_rec - THETA[i][v] - 1.65)
                fr.append(1 - math.exp(-teff / TAU[i][v]))
            print(f"  {nm}: record at {t_rec} s -> top {100*fr[0]:.0f}% "
                  f"settled, bottom {100*fr[1]:.0f}% settled")

if __name__ == "__main__":
    main()
