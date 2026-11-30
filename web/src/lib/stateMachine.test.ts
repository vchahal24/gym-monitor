// STATE MACHINE TESTS
// Purpose: the state machine transitions and the rule checker, the same cases as hardware/test/test_motion.cpp

import { describe, expect, it } from "vitest"
import {
  ACTIVATION_MOVE_MS,
  ACTIVATION_WINDOW_MS,
  RESTING_COUNTDOWN_MS,
  RESTING_DELAY_MS,
  RESTING_TIMEOUT_MS,
} from "../config/state-machine"
import { findViolation, runStateMachine, type movement } from "./stateMachine"

const S = 1000
const T0 = Date.UTC(2026, 10, 16, 17, 0)
function mv(startS: number, endS: number) {
  return { start: T0 + startS * S, end: T0 + endS * S }
}
function at(s: number) {
  return T0 + s * S
}
// a set of reps: count reps of moveS seconds, each followed by a pauseS pause at the top
function reps(startS: number, count: number, moveS: number, pauseS: number): movement[] {
  const out: movement[] = []
  for (let i = 0; i < count; i++) out.push(mv(startS + i * (moveS + pauseS), startS + i * (moveS + pauseS) + moveS))
  return out
}
// [state, seconds from T0] for easy reading
function brief(out: { state: string; at: number }[]) {
  return out.map((t) => [t.state, Math.round((t.at - T0) / 10) / 100])
}

describe("runStateMachine", () => {
  it("uses the gym profile of motion.h", () => {
    expect(ACTIVATION_WINDOW_MS).toBe(1500)
    expect(ACTIVATION_MOVE_MS).toBe(600)
    expect(RESTING_DELAY_MS).toBe(5000)
    expect(RESTING_TIMEOUT_MS).toBe(300_000)
    expect(RESTING_COUNTDOWN_MS).toBe(295_000)
  })

  it("ignores a single knock and brushing past twice, 3 s apart", () => {
    expect(runStateMachine([mv(0, 0.2)])).toEqual([])
    expect(runStateMachine([mv(0, 0.3), mv(3.3, 3.6)])).toEqual([])
    // two short knocks inside one window add up, but not to 0.6 s
    expect(runStateMachine([mv(0, 0.25), mv(0.5, 0.75)])).toEqual([])
  })

  it("activates after 0.6 s of continuous movement", () => {
    expect(brief(runStateMachine([mv(0, 40)]))).toEqual([
      ["ACTIVE", 0.6],
      ["RESTING", 45],
    ])
  })

  it("adds up movement with gaps inside the window", () => {
    // 0.4 s, a 0.3 s gap, then 0.2 s more makes 0.6 s within 1.5 s
    expect(brief(runStateMachine([mv(0, 0.4), mv(0.7, 2)]))[0]).toEqual(["ACTIVE", 0.9])
    // with a 1.2 s gap the first 0.4 s has slid out of the window by the time the second adds up
    expect(brief(runStateMachine([mv(0, 0.4), mv(1.6, 3)]))[0]).toEqual(["ACTIVE", 2.2])
  })

  it("leg-extension reps go ACTIVE within 1.5 s and stay ACTIVE through the pauses", () => {
    for (const pause of [0.3, 0.45, 0.6]) {
      const out = runStateMachine(reps(0, 12, 0.8, pause), undefined, { finish: true })
      expect(out[0].state).toBe("ACTIVE")
      expect(out[0].at - T0).toBeLessThanOrEqual(1500)
      // RESTING only 5 s after the last rep
      const lastRep = 11 * (0.8 + pause) + 0.8
      expect(brief(out.slice(1))).toEqual([
        ["RESTING", Math.round((lastRep + 5) * 100) / 100],
        ["AVAILABLE", Math.round((lastRep + 300) * 100) / 100],
      ])
    }
  })

  it("slow reps with 1 s pauses go ACTIVE within a few reps", () => {
    const out = runStateMachine(reps(0, 6, 1.2, 1))
    expect(out.map((t) => t.state)).toEqual(["ACTIVE", "RESTING"])
    expect(out[0].at - T0).toBeLessThanOrEqual(3 * 2200)
    // known limit: 0.5 s twitches every 1.5 s never add up to 0.6 s in a window (calibration checks real reps)
    expect(runStateMachine(reps(0, 10, 0.5, 1))).toEqual([])
  })

  it("stays ACTIVE through a 4 s stop and goes RESTING after 5 s", () => {
    expect(brief(runStateMachine([mv(0, 10), mv(14, 20)], undefined, { finish: true }))).toEqual([
      ["ACTIVE", 0.6],
      ["RESTING", 25],
      ["AVAILABLE", 320],
    ])
    expect(brief(runStateMachine([mv(0, 10), mv(16, 20)], undefined, { finish: true }))).toEqual([
      ["ACTIVE", 0.6],
      ["RESTING", 15],
      ["ACTIVE", 16],
      ["RESTING", 25],
      ["AVAILABLE", 320],
    ])
  })

  it("goes AVAILABLE 300 s after the last movement", () => {
    expect(runStateMachine([mv(0, 40)], undefined, { finish: true }).at(-1)).toEqual({ state: "AVAILABLE", at: at(340) })
    // not yet at 339 s, yes at 340 s
    expect(runStateMachine([mv(0, 40)], undefined, { until: at(339) }).map((t) => t.state)).toEqual(["ACTIVE", "RESTING"])
    expect(runStateMachine([mv(0, 40)], undefined, { until: at(340) }).at(-1)?.state).toBe("AVAILABLE")
    // and RESTING only once the 5 s are up
    expect(runStateMachine([mv(0, 40)], undefined, { until: at(44) }).map((t) => t.state)).toEqual(["ACTIVE"])
  })

  it("returns to ACTIVE on any movement while RESTING and restarts the timeout", () => {
    // rest 250 s, a 1 s adjustment (short movement still counts while RESTING), then still
    expect(brief(runStateMachine([mv(0, 40), mv(290, 291)], undefined, { finish: true }))).toEqual([
      ["ACTIVE", 0.6],
      ["RESTING", 45],
      ["ACTIVE", 290],
      ["RESTING", 296],
      // 300 s after the adjustment, not after the first rest began
      ["AVAILABLE", 591],
    ])
  })

  it("ends the session if movement resumes after the timeout", () => {
    expect(brief(runStateMachine([mv(0, 40), mv(400, 400.3), mv(500, 560)], undefined, { finish: true }))).toEqual([
      ["ACTIVE", 0.6],
      ["RESTING", 45],
      ["AVAILABLE", 340],
      // 400–400.3 s is a knock from AVAILABLE: ignored
      ["ACTIVE", 500.6],
      ["RESTING", 565],
      ["AVAILABLE", 860],
    ])
  })

  it("continues from a given initial state", () => {
    // ACTIVE since 0 counts as movement at 0, movement from 3 s keeps it ACTIVE
    expect(brief(runStateMachine([mv(3, 20)], { state: "ACTIVE", since: at(0) }))).toEqual([["RESTING", 25]])
    // RESTING since 0 means the last movement was 5 s before, so AVAILABLE 295 s later
    expect(runStateMachine([], { state: "RESTING", since: at(0) }, { finish: true })).toEqual([{ state: "AVAILABLE", at: at(295) }])
  })
})

describe("findViolation", () => {
  function e(state: "AVAILABLE" | "ACTIVE" | "RESTING", s: number) {
    return { state, timestamp: new Date(at(s)).toISOString() }
  }
  it("flags ACTIVE→AVAILABLE, a short ACTIVE and early timeouts", () => {
    expect(findViolation([e("AVAILABLE", 0), e("ACTIVE", 3), e("RESTING", 45), e("AVAILABLE", 340)])).toBeNull()
    expect(findViolation([e("ACTIVE", 3), e("AVAILABLE", 40)])).toMatch(/ACTIVE→AVAILABLE/)
    expect(findViolation([e("RESTING", 3), e("AVAILABLE", 200)])).toMatch(/only 197 s/)
    expect(findViolation([e("ACTIVE", 3), e("RESTING", 5)])).toMatch(/ACTIVE→RESTING after only 2 s/)
  })

  it("passes everything the state machine makes", () => {
    const out = runStateMachine([mv(0, 0.3), ...reps(10, 15, 0.8, 0.5), mv(60, 61), ...reps(200, 10, 1, 1), mv(700, 760)], undefined, {
      finish: true,
    })
    expect(findViolation(out.map((t) => ({ state: t.state, timestamp: new Date(t.at).toISOString() })))).toBeNull()
  })
})
