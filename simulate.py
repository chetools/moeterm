#!/usr/bin/env python3
"""Monte Carlo difficulty calibration for MoeTerm Unit 100 tank activity.

Model: dh/dt = ALPHA*(u/100) - BETA*sqrt(max(h,0)/100)   [%/s]
  u = valve %, h = level %. Gravity drain -> 0 as h -> 0. h clamped [0,100].
Human operators: sampled reaction delay, adjustment interval, gain,
steady-state estimation error, slider noise, attention lapses.
Strategies: rusher (bang-bang, late brake), cautious (low gain, valve cap),
typical (proportional, imperfect ss estimate), skilled (brisk + rate braking).
"""
import os, random, statistics, math, json, sys
from concurrent.futures import ProcessPoolExecutor
# Block-parallel Monte Carlo (2026-12-28), OPT-IN for this script:
# unlike Units 110/210/300, the serial version draws every block from
# ONE shared rng stream, so exact-output parallel is impossible.
# Default (MOETERM_SIM_WORKERS unset) keeps the legacy serial stream
# and bit-identical numbers (~8 s on nvidia4060). Setting
# MOETERM_SIM_WORKERS>1 runs heat x strategy blocks in a pool with
# per-block seeds (20261227 + heat*100 + strategy index): statistically
# equivalent, medians shift slightly. Set =1 to force serial anywhere.

ALPHA = float(sys.argv[1]) if len(sys.argv) > 1 else 5.0   # frozen spec parameters
BETA  = float(sys.argv[2]) if len(sys.argv) > 2 else 2.93  # frozen; u_ss(90)=56%
DT = 0.05

def u_ss(h):  # valve % that holds level h
    return 100.0 * (BETA / ALPHA) * math.sqrt(max(h, 0) / 100.0)

HEATS = {
    1: dict(h0=30.0, dur=95,  steps=[(0,30),(5,45),(45,62)]),
    2: dict(h0=45.0, dur=85,  steps=[(0,45),(5,78)]),
    3: dict(h0=62.0, dur=85,  steps=[(0,62),(5,90)]),
}

def sp_at(heat, t):
    sp = heat["steps"][0][1]
    for ts, v in heat["steps"]:
        if t >= ts: sp = v
    return sp

def run_one(strategy, heat_no, rng):
    heat = HEATS[heat_no]
    h = heat["h0"]; t = 0.0
    u = u_ss(h)
    # human parameters by strategy
    P = {
        #            delay(s)      interval(s)    gain      ss_err   noise  lapse_p  u_cap  brake
        "rusher":   ((0.5,1.2),    (2.5,5.0),     (6,10),   (0.05,0.30),(3,7), 0.08,   100,   0.0),
        "cautious": ((0.5,1.0),    (1.5,3.0),     (0.8,1.6),(-0.05,0.05),(1,3),0.02,   78,    6.0),
        "typical":  ((0.4,0.8),    (1.0,2.2),     (2.0,3.5),(-0.08,0.12),(1.5,4),0.03, 100,   2.0),
        "skilled":  ((0.3,0.55),   (0.7,1.4),     (3.0,4.5),(-0.03,0.03),(0.8,2),0.01, 100,   14.0),
    }[strategy]
    delay = rng.uniform(*P[0]); interval = rng.uniform(*P[1])
    gain = rng.uniform(*P[2]); ss_err = rng.uniform(*P[3])
    noise = rng.uniform(*P[4]); lapse_p = P[5]; u_cap = P[6]; brake = P[7]
    hist = [(0.0, h, sp_at(heat, 0))]  # delayed perception buffer
    next_adj = delay
    iae = 0.0; iae_soft = 0.0; peak = h; valve_travel = 0.0; prev_u = u
    overflow_t = None; settle_t = None
    final_sp = heat["steps"][-1][1]; final_step_t = heat["steps"][-1][0]
    in_band_since = None
    while t < heat["dur"]:
        sp = sp_at(heat, t)
        if t >= next_adj:
            # perceive state as of t-delay
            tp = max(0.0, t - delay)
            idx = max(0, min(len(hist)-1, int(tp / DT)))
            hp = hist[idx][1]
            spp = sp_at(heat, tp)
            idx2 = max(0, idx - int(1.0 / DT))
            rate = (hp - hist[idx2][1]) / max(hist[idx][0] - hist[idx2][0], 0.1)
            if rng.random() < lapse_p:
                pass  # attention lapse: leave valve
            elif strategy == "rusher":
                # full open until close to SP, then guess steady state
                u_new = 100.0 if hp < spp - rng.uniform(0, 4) else u_ss(spp) * (1 + ss_err)
                if hp > spp + 3: u_new = max(0.0, u_ss(spp) - 25)
                u = min(u_cap, max(0.0, u_new + rng.gauss(0, noise)))
            else:
                u_new = u_ss(spp) * (1 + ss_err) + gain * (spp - hp) - brake * rate
                u = min(u_cap, max(0.0, u_new + rng.gauss(0, noise)))
            valve_travel += abs(u - prev_u); prev_u = u
            next_adj = t + interval * rng.uniform(0.7, 1.4)
        dh = ALPHA * (u / 100.0) - BETA * math.sqrt(max(h, 0) / 100.0)
        h = h + dh * DT
        t += DT
        if h >= 100.0:
            h = 100.0; overflow_t = t; peak = 100.0
            iae += abs(sp - h) * DT; iae_soft += max(0, abs(sp-h)-2) * DT
            break
        h = max(0.0, h); peak = max(peak, h)
        e = abs(sp - h); iae += e * DT; iae_soft += max(0, e - 2) * DT
        hist.append((t, h, sp))
        if t > final_step_t and abs(h - final_sp) <= 2:
            if in_band_since is None: in_band_since = t
            if settle_t is None and t - in_band_since >= 5:
                settle_t = in_band_since - final_step_t
        else:
            in_band_since = None
    score = max(0.0, 1000.0 - iae_soft)  # 1 pt per soft %*s, provisional
    return dict(overflow=overflow_t, iae=iae, iae_soft=iae_soft, score=score,
                peak=peak, travel=valve_travel, settle=settle_t, h_end=h)

STRATS = ("rusher", "cautious", "typical", "skilled")
N = 600

def _block(task):
    heat_no, strat, seed = task
    rng = random.Random(seed)
    rs = [run_one(strat, heat_no, rng) for _ in range(N)]
    ov = [r for r in rs if r["overflow"] is not None]
    fin = [r for r in rs if r["overflow"] is None]
    med = lambda xs: statistics.median(xs) if xs else float('nan')
    row = dict(overflow_pct=100*len(ov)/N,
               med_score_fin=med([r["score"] for r in fin]),
               p25_score_fin=sorted([r["score"] for r in fin])[len(fin)//4] if fin else None,
               med_iae=med([r["iae"] for r in rs]),
               med_peak=med([r["peak"] for r in rs]),
               med_travel=med([r["travel"] for r in rs]),
               settle_pct=100*sum(1 for r in fin if r["settle"] is not None)/max(len(fin),1),
               med_overflow_t=med([r["overflow"] for r in ov]))
    line = (f"{strat:10s} {row['overflow_pct']:8.1f}% {row['med_score_fin']:8.0f} "
            f"{(row['p25_score_fin'] or 0):8.0f} {row['med_iae']:7.0f} {row['med_peak']:7.1f} "
            f"{row['med_travel']:9.0f} {row['settle_pct']:6.0f}%")
    return heat_no, strat, row, line

def main():
    workers = int(os.environ.get("MOETERM_SIM_WORKERS", "1"))
    if workers > 1:
        tasks = [(h, s, 20261227 + h * 100 + i)
                 for h in (1, 2, 3) for i, s in enumerate(STRATS)]
        with ProcessPoolExecutor(max_workers=min(workers, 8)) as ex:
            results = list(ex.map(_block, tasks))
    else:
        # legacy serial: one shared rng stream across all blocks,
        # reproduced by seeding each block from the stream position
        # the serial version would have reached -- i.e. run in order
        # with a single rng threaded through (see _block_serial).
        results = _serial_blocks()
    print(f"ALPHA={ALPHA} BETA={BETA}  u_ss: " +
          " ".join(f"{h}%->{u_ss(h):.0f}%" for h in (30,45,62,78,88)))
    print(f"max net fill rate at h=62,u=100: {ALPHA-BETA*math.sqrt(.62):.2f} %/s; "
          f"at h=88: {ALPHA-BETA*math.sqrt(.88):.2f} %/s; drain-only at 88: {-BETA*math.sqrt(.88):.2f} %/s")
    out = {}
    for heat_no in (1, 2, 3):
        print(f"\nHeat {heat_no} (start {HEATS[heat_no]['h0']:.0f}%, steps {HEATS[heat_no]['steps']}, {HEATS[heat_no]['dur']}s)")
        print(f"{'strategy':10s} {'overflow%':>9s} {'medScore':>8s} {'p25Score':>8s} {'medIAE':>7s} {'medPeak':>7s} {'medTravel':>9s} {'settle%':>7s}")
        for h, strat, row, line in results:
            if h != heat_no: continue
            out[f"heat{h}_{strat}"] = row
            print(line)
    with open("sim-results.json", "w") as f: json.dump(out, f, indent=1)

def _serial_blocks():
    rng = random.Random(20261227)
    results = []
    for heat_no in (1, 2, 3):
        for strat in STRATS:
            rs = [run_one(strat, heat_no, rng) for _ in range(N)]
            ov = [r for r in rs if r["overflow"] is not None]
            fin = [r for r in rs if r["overflow"] is None]
            med = lambda xs: statistics.median(xs) if xs else float('nan')
            row = dict(overflow_pct=100*len(ov)/N,
                       med_score_fin=med([r["score"] for r in fin]),
                       p25_score_fin=sorted([r["score"] for r in fin])[len(fin)//4] if fin else None,
                       med_iae=med([r["iae"] for r in rs]),
                       med_peak=med([r["peak"] for r in rs]),
                       med_travel=med([r["travel"] for r in rs]),
                       settle_pct=100*sum(1 for r in fin if r["settle"] is not None)/max(len(fin),1),
                       med_overflow_t=med([r["overflow"] for r in ov]))
            line = (f"{strat:10s} {row['overflow_pct']:8.1f}% {row['med_score_fin']:8.0f} "
                    f"{(row['p25_score_fin'] or 0):8.0f} {row['med_iae']:7.0f} {row['med_peak']:7.1f} "
                    f"{row['med_travel']:9.0f} {row['settle_pct']:6.0f}%")
            results.append((heat_no, strat, row, line))
    return results

if __name__ == "__main__":
    main()
