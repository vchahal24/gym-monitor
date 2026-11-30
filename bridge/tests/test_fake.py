from conftest import LE, LP
from motion_config import read_motion
from sources import CYCLE, fake_nodes


def drive(bridge, clock, nodes, seconds, step=0.02):
    seen = []
    t = 0.0
    while t < seconds:
        for node in nodes:
            for data, xbee in node.step(t):
                seen += [(node.mac, u.kind, u.node.reported if u.node else None, u.rebooted, round(t, 2))
                         for u in bridge.handle(data, xbee)]
        seen += [(u.node.mac, u.kind, None, False, round(t, 2)) for u in bridge.sweep()]
        t += step
        clock.advance(step)
    return seen


def changes(seen, mac):
    out = []
    for m, kind, state, _, t in seen:
        if m == mac and kind == "state" and (not out or out[-1][0] != state):
            out.append((state, t))
    return out


def test_fake_script_covers_every_case(bridge, clock, motion):
    nodes = fake_nodes(motion, seed=1)
    seen = drive(bridge, clock, nodes, CYCLE)
    kinds = {(mac, kind) for mac, kind, *_ in seen}
    assert (LE, "offline") in kinds and (LE, "online") in kinds
    assert (LP, "stale") in kinds and any(mac == LP and rebooted for mac, _, _, rebooted, _ in seen)
    assert (LP, "SENSOR_ERROR") in {(mac, state) for mac, kind, state, *_ in seen if kind == "state"}
    assert (LE, "heartbeat") in kinds
    states = [e["state"] for e in bridge.store.state_events("LE01")]
    assert {"ACTIVE", "RESTING", "AVAILABLE"} <= set(states)
    # LE01 went quiet for 20 s and the bridge saw it as offline in between
    assert [s["reason"] for s in bridge.offline_spans("LE01")] == ["offline"]
    # fake nodes on the bridge's own profile never trip the firmware check
    assert motion.warnings == []


def test_fake_nodes_follow_the_new_timing(bridge, clock, motion):
    seen = drive(bridge, clock, fake_nodes(motion, seed=1), 50)
    le = changes(seen, LE)
    # the knock at 2 s doesn't count, the set starting at 5 s goes ACTIVE within 1.5 s
    assert le[0][0] == "AVAILABLE" and le[1][0] == "ACTIVE" and 5 < le[1][1] <= 6.5
    # the 3 s break inside the set stays ACTIVE, RESTING 5 s after the last rep, AVAILABLE 20 s after it
    last_rep = 18.4 + 3 * 1.3 + 0.8
    assert [s for s, _ in le[:4]] == ["AVAILABLE", "ACTIVE", "RESTING", "AVAILABLE"]
    assert abs(le[2][1] - (last_rep + 5)) < 0.1 and abs(le[3][1] - (last_rep + 20)) < 0.1


def test_old_firmware_fake_nodes_trip_the_warning(bridge, clock, motion):
    legacy = read_motion(log=lambda _: None, profile="legacy")
    drive(bridge, clock, fake_nodes(legacy, seed=1), 50)
    assert motion.warnings and motion.warnings[0]["machineId"] in ("LE01", "LP01")
    assert all(w["matches"] == ["legacy"] for w in motion.warnings)
    assert any("WARNING firmware timing" in line for line in bridge.lines)
