# /// script
# requires-python = ">=3.10"
# dependencies = ["matplotlib==3.9.2", "numpy==2.1.3", "pyserial==3.5"]
# ///
"""Calibrate the motion rules from a GT_MOTION_LOG capture (ms,ax,ay,az,dynamicG,state per sample).

Record:  uv run tools/analyze_motion.py session.csv --port /dev/ttyUSB0   (Ctrl+C to stop, then it analyses)
Analyse: uv run tools/analyze_motion.py session.csv
"""
import argparse
from dataclasses import dataclass, replace
from pathlib import Path
import re
import sys

import numpy as np

MOTION_H = Path(__file__).resolve().parent.parent / "include" / "motion.h"
LINE = re.compile(r"^(\d+),(-?\d+\.?\d*),(-?\d+\.?\d*),(-?\d+\.?\d*),(\d+\.?\d*),(AVAILABLE|ACTIVE|RESTING)\s*$")
STATES = ("AVAILABLE", "ACTIVE", "RESTING")
COLOURS = {"AVAILABLE": "#2FA84F", "ACTIVE": "#D64545", "RESTING": "#F2C94C"}
SAMPLE_MS = 20
MIN_REP_S = 0.5  # a set starts at its first burst this long; shorter ones before it are bumps (knocks, brushing past)
WRAP = 1 << 32


@dataclass(frozen=True)
class Settings:
    thresholdG: float = 0.15
    confirmSamples: int = 4
    activationWindowMs: int = 1500
    activationMoveMs: int = 600
    restingDelayMs: int = 5000
    restTimeoutMs: int = 300000


def read_settings(path=MOTION_H, bench=False):
    """Settings from motion.h; the gym or bench branch of restTimeoutMs."""
    s = Settings()
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as error:
        print(f"Cannot read {path} ({error}); using defaults")
        return s
    values = {}
    for name in ("thresholdG", "confirmSamples", "activationWindowMs", "activationMoveMs", "restingDelayMs"):
        match = re.search(rf"\b{name}\s*=\s*([0-9]*\.?[0-9]+)f?\s*;", text)
        if match:
            values[name] = float(match.group(1)) if name == "thresholdG" else int(match.group(1))
        else:
            print(f"{name} not found in {path}; using default {getattr(s, name)}")
    timeouts = re.findall(r"\brestTimeoutMs\s*=\s*(\d+)\s*;", text)
    bench_first = re.search(r"#ifdef\s+GT_BENCH[^#]*restTimeoutMs", text) is not None
    if len(timeouts) == 2:
        values["restTimeoutMs"] = int(timeouts[0 if bench == bench_first else 1])
    elif len(timeouts) == 1:
        values["restTimeoutMs"] = int(timeouts[0])
    return replace(s, **values)


class Motion:
    """Python port of Motion::update() in include/motion.h (float32, like the ESP32)."""
    def __init__(self, s: Settings):
        self.s = s
        self.threshold = np.float32(s.thresholdG)
        self.size = s.activationWindowMs // SAMPLE_MS
        self.needed = s.activationMoveMs // SAMPLE_MS
        self.window = [False] * self.size
        self.head = self.count = self.consecutive = self.last = 0
        self.gravity = None
        self.state = "AVAILABLE"
        self.dynamic = np.float32(0)

    def update(self, a, now):
        a = np.asarray(a, dtype=np.float32)
        if self.gravity is None:
            self.gravity = a.copy()
        d = a - self.gravity
        self.dynamic = np.sqrt(np.float32((d * d).sum(dtype=np.float32)))
        self.gravity = self.gravity + np.float32(0.025) * d
        moving = bool(self.dynamic >= self.threshold)
        self.count += int(moving) - int(self.window[self.head])
        self.window[self.head] = moving
        self.head = (self.head + 1) % self.size
        confirmed = False
        if moving:
            self.consecutive = min(self.consecutive + 1, self.s.confirmSamples)
            confirmed = self.consecutive == self.s.confirmSamples
        else:
            self.consecutive = 0
        if self.state == "AVAILABLE":
            if self.count >= self.needed:
                self.last, self.state = now, "ACTIVE"
        elif confirmed:
            self.last, self.state = now, "ACTIVE"
        since = (now - self.last) % WRAP
        if self.state != "AVAILABLE" and since >= self.s.restTimeoutMs:
            self.state = "AVAILABLE"
        elif self.state == "ACTIVE" and since >= self.s.restingDelayMs:
            self.state = "RESTING"
        return self.state


def replay(samples, s):
    m = Motion(s)
    return [m.update(row[1:4], row[0]) for row in samples]


def capture(port, out, baud):
    import serial
    print(f"Recording {port} to {out}; press Ctrl+C to stop")
    count = 0
    with serial.Serial(port, baud, timeout=1) as uart, open(out, "w", encoding="ascii") as f:
        try:
            while True:
                line = uart.readline().decode("ascii", "replace").strip()
                if LINE.match(line):
                    f.write(line + "\n")
                    count += 1
                    if count % 500 == 0:
                        print(f"  {count / 50:.0f} s, last: {line}", flush=True)
                elif line:
                    print(f"  node: {line}", flush=True)
        except KeyboardInterrupt:
            pass
    print(f"Saved {count} samples ({count / 50:.0f} s)")


def load(path):
    samples, skipped = [], 0
    for line in Path(path).read_text(encoding="ascii", errors="replace").splitlines():
        match = LINE.match(line.strip())
        if match:
            ms, ax, ay, az, dyn, state = match.groups()
            samples.append((int(ms), float(ax), float(ay), float(az), float(dyn), state))
        elif line.strip():
            skipped += 1
    if not samples:
        sys.exit(f"No ms,ax,ay,az,dynamicG,state lines in {path}. Was the node flashed with -e esp32dev-log?")
    # unwrap millis() so times only go forward
    t, base, previous = [], 0, samples[0][0]
    for row in samples:
        if row[0] < previous - WRAP // 2:
            base += WRAP
        previous = row[0]
        t.append(row[0] + base)
    return samples, (np.array(t) - t[0]) / 1000.0, skipped


def otsu(values):
    """Split threshold that best separates two groups (rest vs motion), on log scale."""
    v = np.log10(np.maximum(values, 1e-4))
    hist, edges = np.histogram(v, bins=200)
    centres = (edges[:-1] + edges[1:]) / 2
    w = np.cumsum(hist)
    mu = np.cumsum(hist * centres)
    total, mean = w[-1], mu[-1] / w[-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        between = (mean * w - mu) ** 2 / (w * (total - w))
    return 10 ** centres[np.nanargmax(between)]


def rolling_max(x, n):
    pad = np.concatenate([np.zeros(n // 2), x, np.zeros(n // 2)])
    return np.array([pad[i:i + n].max() for i in range(len(x))])


def spans(mask, t, bridge_s=0.2):
    """(start, end) runs of True, joining dropouts shorter than bridge_s (oscillation zero crossings)."""
    out = []
    start = None
    for i, on in enumerate(mask):
        if on and start is None:
            start = i
        elif not on and start is not None:
            out.append([t[start], t[i - 1] + SAMPLE_MS / 1000])
            start = None
    if start is not None:
        out.append([t[start], t[-1] + SAMPLE_MS / 1000])
    joined = []
    for a, b in out:
        if joined and a - joined[-1][1] < bridge_s:
            joined[-1][1] = b
        else:
            joined.append([a, b])
    return joined


def pct(x, ps):
    return "  ".join(f"p{p}={np.percentile(x, p):.3f}" for p in ps) if len(x) else "none"


def transitions(t, states):
    out, last = [], None
    for ti, s in zip(t, states):
        if s != last:
            out.append((ti, s))
            last = s
    return out


def summary(t, states):
    counts = {s: 0 for s in STATES}
    for s in states:
        counts[s] += 1
    total = max(1, len(states))
    parts = [f"{s} {100 * counts[s] / total:.0f}%" for s in STATES]
    activations = sum(1 for a, b in zip(states, states[1:]) if a == "AVAILABLE" and b == "ACTIVE")
    rests = sum(1 for a, b in zip(states, states[1:]) if a == "ACTIVE" and b == "RESTING")
    return f"{', '.join(parts)}; {activations} activations, {rests} ACTIVE->RESTING"


def round_to(x, step):
    return int(np.ceil(x / step) * step)


def analyse(samples, t, current, set_gap, plot):
    ax = np.array([r[1:4] for r in samples])
    # recompute dynamic g from the raw axes with the firmware filter (the logged value is rounded)
    m = Motion(current)
    dyn = []
    for r in samples:
        m.update(r[1:4], r[0])
        dyn.append(float(m.dynamic))
    dyn = np.array(dyn)
    logged = [r[5] for r in samples]
    print(f"{len(samples)} samples, {t[-1]:.0f} s; |a| median {np.median(np.linalg.norm(ax, axis=1)):.3f} g")

    # 1. rest vs motion, split on the 0.5 s rolling max (so zero crossings inside a rep still count as motion)
    envelope = rolling_max(dyn, 25)
    split = otsu(envelope)
    rest, motion = dyn[envelope < split], dyn[envelope >= split]
    print(f"\nDynamic g (rest/motion split at {split:.3f} g on the 0.5 s envelope)")
    print(f"  at rest   ({len(rest) / 50:6.0f} s): {pct(rest, [50, 90, 99, 99.9])}  max={rest.max() if len(rest) else 0:.3f}")
    print(f"  in motion ({len(motion) / 50:6.0f} s): {pct(motion, [10, 25, 50, 90])}")
    if not len(rest) or not len(motion):
        print("  Need both still time and movement in the recording to suggest values.")
        return

    # threshold: well above rest noise, and at most half the typical motion sample (keeps most of each rep)
    floor = 1.5 * np.percentile(rest, 99.9)
    ceiling = 0.5 * np.median(motion)
    threshold = float(np.clip(round(max(floor, min(current.thresholdG, ceiling)), 2), 0.05, 0.5))
    if floor > ceiling:
        print(f"  ! rest noise ({floor:.3f} g with margin) overlaps motion ({ceiling:.3f} g); placement or mounting needs a look")

    # 2. bursts and gaps at that threshold
    bursts = spans(dyn >= threshold, t)
    lengths = np.array([b - a for a, b in bursts])
    gaps = np.array([b[0] - a[1] for a, b in zip(bursts, bursts[1:])])
    print(f"\nMovement bursts at {threshold:.2f} g: {len(bursts)}")
    if len(lengths):
        print(f"  burst length s: {pct(lengths, [10, 50, 90])}  max={lengths.max():.2f}")
    if len(gaps):
        print(f"  gap length s:   {pct(gaps, [10, 50, 90])}  max={gaps.max():.1f}")

    # sets: bursts closer than set_gap, from the first rep-length burst; under 2 s of movement is a bump
    sets, current_set = [], []
    for i, b in enumerate(bursts):
        if current_set and b[0] - bursts[current_set[-1]][1] >= set_gap:
            sets.append(current_set)
            current_set = []
        current_set.append(i)
    if current_set:
        sets.append(current_set)
    real, bumps = [], []
    for s in sets:
        first = next((k for k, i in enumerate(s) if lengths[i] >= MIN_REP_S), None)
        if first is None or sum(lengths[i] for i in s[first:]) < 2:
            bumps.append(s)
            continue
        if first:
            bumps.append(s[:first])
        real.append(s[first:])
    pauses = [bursts[i + 1][0] - bursts[i][1] for s in real for i in s[:-1]]
    longest = max(pauses, default=0)
    print(f"  {len(real)} sets, {len(bumps)} bumps (sets: bursts closer than {set_gap:g} s)")
    for n, s in enumerate(real, 1):
        inner = [bursts[i + 1][0] - bursts[i][1] for i in s[:-1]]
        print(f"   set {n}: {bursts[s[0]][0]:7.1f}-{bursts[s[-1]][1]:7.1f} s, {len(s)} bursts, "
              f"longest pause {max(inner, default=0):.1f} s")
    print(f"  longest pause inside a set: {longest:.1f} s")

    # 3. activation: movement inside a window must beat the worst bump and stay under the start of every set
    moving = (dyn >= threshold).astype(int)
    win = current.activationWindowMs // SAMPLE_MS
    in_window = np.convolve(moving, np.ones(win, dtype=int))[:len(moving)] * SAMPLE_MS
    def peak(i0, i1):
        return int(in_window[i0:i1].max()) if i1 > i0 else 0
    idx = lambda sec: int(np.searchsorted(t, sec))
    bump_ms = max((peak(idx(bursts[s[0]][0]), idx(bursts[s[-1]][1] + current.activationWindowMs / 1000)) for s in bumps),
                  default=0)
    set_ms = min((peak(idx(bursts[s[0]][0]), idx(bursts[s[0]][0] + 2.0)) for s in real), default=0)
    move = current.activationMoveMs
    if bump_ms or set_ms:
        low, high = bump_ms * 1.25 + SAMPLE_MS, set_ms * 0.8 if set_ms else win * SAMPLE_MS
        move = round_to(np.clip((low + high) / 2 if low < high else max(low, 200), 200, win * SAMPLE_MS - 100), SAMPLE_MS)
        print(f"\nActivation ({current.activationWindowMs} ms window): bumps reach {bump_ms} ms of movement, "
              f"the first 2 s of each set at least {set_ms} ms")
        if low >= high:
            print("  ! a bump moved as much as the start of a set; a longer window may help")
    delay = max(3000, round_to((longest * 1.5 + 1) * 1000, 500))

    if real:
        suggested = replace(current, thresholdG=threshold, activationMoveMs=move, restingDelayMs=delay)
        print("\nSuggested (motion.h)                current -> suggested")
        for name in ("thresholdG", "activationWindowMs", "activationMoveMs", "restingDelayMs"):
            print(f"  {name:22s} {getattr(current, name):>10} -> {getattr(suggested, name)}")
        print(f"  {'restTimeoutMs':22s} {current.restTimeoutMs:>10} (unchanged)")
    else:
        suggested = current
        print("\nNo set found (a set is at least 2 s of reps), so no suggestions. Record at least one real set.")

    # 4. replay through the rules
    before, after = replay(samples, current), replay(samples, suggested)
    agree = np.mean([a == b for a, b in zip(before, logged)])
    print(f"\nReplay with current settings matches the node's logged states {100 * agree:.1f}% of samples")
    print(f"  logged:    {summary(t, logged)}")
    print(f"  current:   {summary(t, before)}")
    print(f"  suggested: {summary(t, after)}")
    print("  suggested transitions:", ", ".join(f"{s}@{ti:.1f}s" for ti, s in transitions(t, after)[:30]))

    if plot:
        draw(t, dyn, current, suggested, bursts, {"logged": logged, "current": before, "suggested": after}, plot)


def draw(t, dyn, current, suggested, bursts, timelines, out):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, (top, bottom) = plt.subplots(2, 1, figsize=(14, 6), sharex=True, gridspec_kw={"height_ratios": [3, 1]})
    for a, b in bursts:
        top.axvspan(a, b, color="#E8A33D", alpha=0.35, lw=0)
    top.plot(t, dyn, lw=0.6, color="#0B4A2E", label="dynamic g")
    top.axhline(current.thresholdG, color="#5A2E1F", ls="--", lw=1, label=f"current threshold {current.thresholdG:.2f} g")
    top.axhline(suggested.thresholdG, color="#D64545", ls="-", lw=1, label=f"suggested threshold {suggested.thresholdG:.2f} g")
    top.set_ylabel("dynamic acceleration (g)")
    top.set_ylim(0, max(0.5, float(np.percentile(dyn, 99.5)) * 1.2))
    top.legend(loc="upper right", fontsize=8)
    top.set_title("Motion calibration (shaded: movement bursts at the suggested threshold)")
    for row, (name, states) in enumerate(timelines.items()):
        for start, state in transitions(t, states):
            bottom.axvspan(start, t[-1], ymin=1 - (row + 1) / 3, ymax=1 - row / 3, color=COLOURS[state], lw=0)
    bottom.set_yticks([5 / 6, 3 / 6, 1 / 6])
    bottom.set_yticklabels(list(timelines))
    bottom.set_ylim(0, 1)
    bottom.set_xlabel("time (s)")
    fig.tight_layout()
    fig.savefig(out, dpi=120)
    print(f"\nPlot saved to {out}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("csv", help="capture file to read (or write, with --port)")
    parser.add_argument("--port", help="record from this ESP32 serial port first (Ctrl+C to stop)")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--profile", choices=["gym", "bench"], default="gym", help="restTimeoutMs to replay with")
    parser.add_argument("--set-gap", type=float, default=15.0, help="bursts closer than this many s are one set")
    parser.add_argument("--plot", help="PNG to save (default: next to the CSV)")
    parser.add_argument("--no-plot", action="store_true")
    args = parser.parse_args()
    if args.port:
        capture(args.port, args.csv, args.baud)
    current = read_settings(bench=args.profile == "bench")
    print(f"motion.h ({args.profile}): {current}")
    samples, t, skipped = load(args.csv)
    if skipped:
        print(f"Skipped {skipped} non-sample lines (boot and state messages)")
    plot = None if args.no_plot else (args.plot or str(Path(args.csv).with_suffix(".png")))
    analyse(samples, t, current, args.set_gap, plot)


if __name__ == "__main__":
    main()
