"""Reads the firmware's motion timing from hardware/include/motion.h, and checks the nodes behave like it."""
from dataclasses import dataclass, field
from pathlib import Path
import re

from hardware_link import HARDWARE, OFFLINE_AFTER

MOTION_H = HARDWARE / "include" / "motion.h"
PROFILES = ("gym", "bench", "legacy")
# (pattern, divisor to get seconds or g, fallback); fallbacks are the gym profile
FIELDS = {
    "thresholdG": (re.compile(r"\bthresholdG\s*=\s*([0-9]*\.?[0-9]+)f?\s*;"), 1, 0.15),
    "activationWindowSeconds": (re.compile(r"\bactivationWindowMs\s*=\s*(\d+)\s*;"), 1000, 1.5),
    "activationMoveSeconds": (re.compile(r"\bactivationMoveMs\s*=\s*(\d+)\s*;"), 1000, 0.6),
    "restingDelaySeconds": (re.compile(r"\brestingDelayMs\s*=\s*(\d+)\s*;"), 1000, 5.0),
}
TIMEOUT = re.compile(r"\brestTimeoutMs\s*=\s*(\d+)\s*;")
# #ifdef GT_BENCH ... restTimeoutMs = <bench> ... #else ... restTimeoutMs = <gym> ... #endif
BENCH_BLOCK = re.compile(r"#ifdef\s+GT_BENCH\b(.*?)#else\b(.*?)#endif", re.S)
FALLBACK_TIMEOUT = {"gym": 300.0, "bench": 20.0}
# The firmware the nodes ran before the activation window and the 5 s resting delay (Nov 2026).
# Not in motion.h any more; --profile legacy serves it until both nodes are reflashed.
LEGACY = {"thresholdG": 0.10, "activationWindowSeconds": 0.08, "activationMoveSeconds": 0.08,
          "restingDelaySeconds": 0.4, "restingTimeoutSeconds": 3.0}
TIMING = ("thresholdG", "activationWindowSeconds", "activationMoveSeconds", "restingDelaySeconds", "restingTimeoutSeconds")


@dataclass
class MotionConfig:
    thresholdG: float
    restingTimeoutSeconds: float
    restingDelaySeconds: float
    source: str
    missing: list[str] = field(default_factory=list)
    offlineAfterSeconds: int = OFFLINE_AFTER
    activationWindowSeconds: float = 1.5
    activationMoveSeconds: float = 0.6
    profile: str = "gym"
    profiles: dict = field(default_factory=dict)  # name -> timing, every profile the bridge knows
    warnings: list = field(default_factory=list)  # nodes that don't behave like this profile (FirmwareCheck)

    def api(self):
        return {"restingTimeoutSeconds": self.restingTimeoutSeconds, "restingDelaySeconds": self.restingDelaySeconds,
                "thresholdG": self.thresholdG, "offlineAfterSeconds": self.offlineAfterSeconds, "source": self.source,
                "profile": self.profile, "activationWindowSeconds": self.activationWindowSeconds,
                "activationMoveSeconds": self.activationMoveSeconds, "profiles": self.profiles,
                "firmwareWarnings": list(self.warnings)}

    def describe(self):
        return (f"profile {self.profile} from {self.source}: {self.thresholdG:.2f} g threshold, ACTIVE after "
                f"{self.activationMoveSeconds:g} s of movement in {self.activationWindowSeconds:g} s, RESTING after "
                f"{self.restingDelaySeconds:g} s, AVAILABLE {self.restingTimeoutSeconds:g} s after the last movement")


def read_motion(path=MOTION_H, log=print, profile="gym"):
    if profile not in PROFILES:
        raise ValueError(f"profile must be one of {', '.join(PROFILES)}")
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError as error:
        log(f"Motion config: cannot read {path} ({error}); using defaults")
        text = ""
    shared, missing = {}, []
    for name, (pattern, divisor, fallback) in FIELDS.items():
        match = pattern.search(text)
        if match:
            shared[name] = round(float(match.group(1)) / divisor, 6)
        else:
            shared[name] = fallback
            missing.append(name)
            if text:
                log(f"Motion config: {name} not found in {path}; using default {fallback}")
    timeouts = {}
    block = BENCH_BLOCK.search(text)
    branches = {"gym": block.group(2), "bench": block.group(1)} if block else {"gym": text, "bench": ""}
    for name, part in branches.items():
        match = TIMEOUT.search(part)
        if match:
            timeouts[name] = round(int(match.group(1)) / 1000, 6)
        elif name == "bench" and not block and "restingTimeoutSeconds (gym)" not in missing:
            timeouts[name] = timeouts["gym"]  # no bench branch: both profiles build the same
        else:
            timeouts[name] = FALLBACK_TIMEOUT[name]
            missing.append(f"restingTimeoutSeconds ({name})")
            if text:
                log(f"Motion config: restTimeoutMs for {name} not found in {path}; using default {FALLBACK_TIMEOUT[name]:g}")
    profiles = {name: {**shared, "restingTimeoutSeconds": timeouts[name]} for name in ("gym", "bench")}
    profiles["legacy"] = dict(LEGACY)
    chosen = profiles[profile]
    source = "legacy" if profile == "legacy" else "motion.h" if not missing else "default"
    return MotionConfig(**chosen, source=source, missing=missing, profile=profile, profiles=profiles)


class FirmwareCheck:
    """Warns when a node's timing doesn't fit the selected profile, e.g. it still runs older firmware.

    Under the firmware rules ACTIVE always lasts at least restingDelay (it starts at a movement), and
    RESTING that ends in AVAILABLE lasts restingTimeout - restingDelay. Both are measured per node from
    packet arrival times, only when both changes were seen live in the same boot.
    """
    def __init__(self, motion, log=print):
        self.motion, self.log = motion, log
        self.entered = {}  # machine id -> (state, monotonic time, boot)

    @staticmethod
    def tolerance(expected):
        return max(1.5, 0.1 * expected)  # packet latency, a 0.9 s retry, rounding

    def matching(self, field, seconds):
        def expected(t):
            return t["restingDelaySeconds"] if field == "active" else t["restingTimeoutSeconds"] - t["restingDelaySeconds"]
        return [name for name, t in self.motion.profiles.items()
                if (seconds >= expected(t) - self.tolerance(expected(t)) if field == "active"
                    else abs(seconds - expected(t)) <= self.tolerance(expected(t)))]

    def reset(self, machine_id):
        self.entered.pop(machine_id, None)

    def observe(self, machine_id, state, mono, boot):
        """A live state change; returns a new warning dict, or None."""
        before = self.entered.get(machine_id)
        self.entered[machine_id] = (state, mono, boot)
        if not before or before[2] != boot:
            return None
        previous, at, _ = before
        seconds = mono - at
        m = self.motion
        if previous == "ACTIVE" and state == "RESTING":
            if m.profile in self.matching("active", seconds):
                return None
            expected = f"at least {m.restingDelaySeconds:g} s"
            what = f"went RESTING {seconds:.1f} s after ACTIVE"
            fits = [p for p in self.matching("active", seconds) if p != m.profile]
        elif previous == "RESTING" and state == "AVAILABLE":
            if m.profile in self.matching("resting", seconds):
                return None
            expected = f"{m.restingTimeoutSeconds - m.restingDelaySeconds:g} s"
            what = f"went AVAILABLE {seconds:.1f} s after RESTING"
            fits = [p for p in self.matching("resting", seconds) if p != m.profile]
        else:
            return None
        hint = (f"that fits the {' or '.join(fits)} profile: reflash the node, or restart the bridge with "
                f"--profile {fits[0]}" if fits else "it fits no known profile: check motion.h and reflash the node")
        warning = {"machineId": machine_id, "profile": m.profile, "observedSeconds": round(seconds, 1),
                   "matches": fits, "message": f"{machine_id} {what}; the {m.profile} profile expects {expected}, {hint}"}
        known = next((w for w in m.warnings if w["machineId"] == machine_id), None)
        if known and known["matches"] == fits:
            known.update(warning)
            return None
        m.warnings[:] = [w for w in m.warnings if w["machineId"] != machine_id] + [warning]
        self.log(f"WARNING firmware timing: {warning['message']}")
        return warning
