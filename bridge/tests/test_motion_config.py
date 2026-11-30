from pathlib import Path

import pytest

from motion_config import MOTION_H, FirmwareCheck, read_motion

# the header before the activation window and the build profiles, as the nodes may still run it
OLD_HEADER = """
class Motion {
public:
    static constexpr float thresholdG = 0.10f;
    static constexpr uint32_t restTimeoutMs = 3000;
    State update(Acceleration sample, uint32_t now) {
        if (state != State::Available && now - lastMotion >= restTimeoutMs) state = State::Available;
        else if (state == State::Active && now - lastMotion >= 400) state = State::Resting;
    }
};
"""

HEADER = """
class Motion {
public:
    static constexpr float thresholdG = 0.20f;
    static constexpr uint32_t activationWindowMs = 2000;
    static constexpr uint32_t activationMoveMs = 800;
    static constexpr uint32_t restingDelayMs = 4000;
#ifdef GT_BENCH
    static constexpr uint32_t restTimeoutMs = 30000;
#else
    static constexpr uint32_t restTimeoutMs = 600000;
#endif
};
"""


def write(tmp_path, text):
    path = tmp_path / "motion.h"
    path.write_text(text)
    return path


def test_reads_the_real_motion_h():
    lines = []
    gym = read_motion(MOTION_H, lines.append)
    assert gym.source == "motion.h" and not gym.missing and not lines
    assert (gym.profile, gym.thresholdG, gym.restingDelaySeconds, gym.restingTimeoutSeconds) == ("gym", 0.15, 5.0, 300.0)
    assert (gym.activationWindowSeconds, gym.activationMoveSeconds) == (1.5, 0.6)
    bench = read_motion(MOTION_H, lines.append, profile="bench")
    assert bench.restingTimeoutSeconds == 20.0 and bench.restingDelaySeconds == 5.0 and not lines
    assert gym.profiles == bench.profiles and gym.profiles["bench"]["restingTimeoutSeconds"] == 20.0
    api = bench.api()
    assert api["profile"] == "bench" and api["source"] == "motion.h" and api["offlineAfterSeconds"] == 16
    for old in ("restingTimeoutSeconds", "restingDelaySeconds", "thresholdG", "offlineAfterSeconds", "source"):
        assert old in api


def test_legacy_profile_is_the_firmware_before_round_six():
    legacy = read_motion(MOTION_H, lambda _: None, profile="legacy")
    assert (legacy.thresholdG, legacy.restingDelaySeconds, legacy.restingTimeoutSeconds) == (0.10, 0.4, 3.0)
    assert legacy.source == "legacy" and legacy.api()["profile"] == "legacy"


def test_follows_other_values_and_both_branches(tmp_path):
    path = write(tmp_path, HEADER)
    gym = read_motion(path, lambda _: None)
    bench = read_motion(path, lambda _: None, profile="bench")
    assert (gym.thresholdG, gym.activationWindowSeconds, gym.activationMoveSeconds) == (0.2, 2.0, 0.8)
    assert gym.restingDelaySeconds == 4.0 and gym.restingTimeoutSeconds == 600 and bench.restingTimeoutSeconds == 30


def test_without_a_bench_branch_both_profiles_match(tmp_path):
    path = write(tmp_path, HEADER.replace("#ifdef GT_BENCH\n    static constexpr uint32_t restTimeoutMs = 30000;\n#else\n", "")
                 .replace("#endif\n", ""))
    lines = []
    bench = read_motion(path, lines.append, profile="bench")
    assert bench.restingTimeoutSeconds == 600 and bench.source == "motion.h" and not lines


def test_old_header_falls_back_with_log_lines(tmp_path):
    lines = []
    cfg = read_motion(write(tmp_path, OLD_HEADER), lines.append)
    assert cfg.source == "default" and cfg.thresholdG == 0.10 and cfg.restingTimeoutSeconds == 3.0
    assert cfg.missing == ["activationWindowSeconds", "activationMoveSeconds", "restingDelaySeconds"]
    assert cfg.restingDelaySeconds == 5.0 and len(lines) == 3 and all("not found" in line for line in lines)


def test_missing_value_falls_back_with_a_log_line(tmp_path):
    lines = []
    cfg = read_motion(write(tmp_path, HEADER.replace("restingDelayMs = 4000", "restingDelay = 4000")), lines.append)
    assert cfg.restingDelaySeconds == 5.0 and cfg.source == "default" and cfg.missing == ["restingDelaySeconds"]
    assert len(lines) == 1 and "restingDelaySeconds not found" in lines[0]


def test_missing_file_falls_back(tmp_path):
    lines = []
    cfg = read_motion(tmp_path / "nope.h", lines.append)
    assert cfg.source == "default" and "using defaults" in lines[0] and len(lines) == 1
    assert cfg.restingTimeoutSeconds == 300 and read_motion(tmp_path / "nope.h", lines.append, "bench").restingTimeoutSeconds == 20


def test_unknown_profile_is_refused():
    with pytest.raises(ValueError):
        read_motion(MOTION_H, lambda _: None, profile="fast")


def run(check, changes, boot="b1"):
    # changes: (state, seconds until the next one)
    t, out = 0.0, []
    for state, wait in changes:
        out.append(check.observe("LE01", state, t, boot))
        t += wait
    return out


def test_firmware_check_accepts_the_selected_profile():
    for profile, delay, resting in (("gym", 5.2, 295.0), ("bench", 9.0, 15.3), ("legacy", 0.5, 2.6)):
        motion = read_motion(MOTION_H, lambda _: None, profile=profile)
        check = FirmwareCheck(motion, lambda _: None)
        changes = [("AVAILABLE", 1), ("ACTIVE", delay), ("RESTING", 2), ("ACTIVE", delay), ("RESTING", resting), ("AVAILABLE", 0)]
        assert run(check, changes) == [None] * 6 and motion.warnings == []


def test_firmware_check_names_the_profile_the_node_matches():
    lines = []
    motion = read_motion(MOTION_H, lambda _: None)
    check = FirmwareCheck(motion, lines.append)
    # old firmware under the gym profile: ACTIVE for 0.4 s is too short for any 5 s profile
    out = run(check, [("AVAILABLE", 1), ("ACTIVE", 0.4), ("RESTING", 2.6), ("AVAILABLE", 0)])
    assert out[2]["matches"] == ["legacy"] and "--profile legacy" in out[2]["message"]
    assert out[3] is None and len(motion.warnings) == 1 and len(lines) == 1  # same conclusion, logged once
    # bench nodes under the gym profile
    check, motion.warnings[:] = FirmwareCheck(motion, lines.append), []
    out = run(check, [("ACTIVE", 6), ("RESTING", 15), ("AVAILABLE", 0)])
    assert out[2]["matches"] == ["bench"] and motion.warnings[0]["observedSeconds"] == 15


def test_firmware_check_ignores_changes_across_a_reboot_or_reset():
    motion = read_motion(MOTION_H, lambda _: None)
    check = FirmwareCheck(motion, lambda _: None)
    check.observe("LE01", "ACTIVE", 0, "b1")
    assert check.observe("LE01", "RESTING", 0.4, "b2") is None
    check.observe("LE01", "RESTING", 10, "b2")
    check.reset("LE01")
    assert check.observe("LE01", "AVAILABLE", 12.6, "b2") is None and motion.warnings == []


def test_bridge_header_path_is_the_firmware():
    assert MOTION_H == Path(__file__).resolve().parents[2] / "hardware" / "include" / "motion.h"
