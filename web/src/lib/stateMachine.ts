// SENSOR STATE MACHINE
// Purpose: the sensor nodes state machine (docs/DATA_CONTRACT.md §0) as a pure function over movement
// the mock runs its simulated movement through this so its events follow the exact rules the firmware will
// this must match the ESP32 firmware, its also the reference for porting it over

// timing constants (shared with the firmware) + types
import { ACTIVATION_MOVE_MS, ACTIVATION_WINDOW_MS, RESTING_COUNTDOWN_MS, RESTING_DELAY_MS, RESTING_TIMEOUT_MS } from "../config/state-machine"
import type { MachineState } from "../types"

// a span of continuous movement above the threshold, epoch ms
export interface movement {
  start: number
  end: number
}

export interface transition {
  state: MachineState
  at: number
}

export interface initialState {
  state: MachineState
  since: number // when state began, for RESTING thats RESTING_DELAY_MS after the last movement
}

// runs the state machine over movements (sorted, no overlaps) and returns the state changes
// the same rules as Motion::update() in hardware/include/motion.h, on movement spans instead of 50 Hz samples
//   i. AVAILABLE: ACTIVE once the movement in the last ACTIVATION_WINDOW_MS adds up to ACTIVATION_MOVE_MS,
//      gaps inside the window are fine, a knock or someone brushing past doesnt get there
//   ii. ACTIVE: RESTING_DELAY_MS after the last movement, any movement before that keeps it ACTIVE
//   iii. RESTING: any movement gives ACTIVE at its start, else AVAILABLE RESTING_TIMEOUT_MS after the last movement
//   iv. ACTIVE never goes straight to AVAILABLE
//
// the run always ends with RESTING after the last movement, finish closes it with AVAILABLE after the timeout
// until only returns changes at or before until (plus the trailing AVAILABLE if its passed by then)
export function runStateMachine(
  movements: readonly movement[],
  initial: initialState = { state: "AVAILABLE", since: Number.NEGATIVE_INFINITY },
  { finish = false, until }: { finish?: boolean; until?: number } = {},
): transition[] {
  const limit = until ?? Number.POSITIVE_INFINITY
  const out: transition[] = []
  let state = initial.state
  // the last movement, both timers count from it (an ACTIVE start counts as movement, like the firmware)
  let lastEnd = state === "RESTING" ? initial.since - RESTING_DELAY_MS : state === "ACTIVE" ? initial.since : Number.NEGATIVE_INFINITY
  // records a change, false once were past the limit
  function emit(s: MachineState, at: number) {
    if (at > limit) return false
    out.push({ state: s, at })
    state = s
    return true
  }
  // the timers that fire before t (a movement starting right at a timer wins), false once were past the limit
  function timersBefore(t: number) {
    if (state === "ACTIVE" && lastEnd + RESTING_DELAY_MS < t && !emit("RESTING", lastEnd + RESTING_DELAY_MS)) return false
    if (state === "RESTING" && lastEnd + RESTING_TIMEOUT_MS < t && !emit("AVAILABLE", lastEnd + RESTING_TIMEOUT_MS)) return false
    return true
  }

  for (let i = 0; i < movements.length; i++) {
    const m = movements[i]
    if (m.start > limit) break
    if (m.end <= m.start) continue
    if (!timersBefore(m.start)) break

    if (state === "AVAILABLE") {
      const at = activationTime(movements, i)
      if (at === null) continue
      if (!emit("ACTIVE", at)) break
    } else if (state === "RESTING") {
      if (!emit("ACTIVE", m.start)) break
    }
    lastEnd = m.end
  }

  // the trailing timers: RESTING follows the last movement (up to until), AVAILABLE only when finishing or its passed by until
  if (state === "ACTIVE") emit("RESTING", lastEnd + RESTING_DELAY_MS)
  const free = lastEnd + RESTING_TIMEOUT_MS
  if (state === "RESTING" && (finish || (until !== undefined && free <= until))) emit("AVAILABLE", free)
  return out
}

// when movement i takes an AVAILABLE machine ACTIVE, or null if it never gets enough movement in the window
// inside a movement the movement-in-window total never goes down, so a binary search over whole ms finds the first time
function activationTime(movements: readonly movement[], i: number): number | null {
  const m = movements[i]
  // movement in [t - window, t]
  function inWindow(t: number) {
    let tot = 0
    for (let j = i; j >= 0; j--) {
      const w = movements[j]
      if (w.end <= t - ACTIVATION_WINDOW_MS) break
      tot += Math.max(0, Math.min(w.end, t) - Math.max(w.start, t - ACTIVATION_WINDOW_MS))
    }
    return tot
  }
  let hi = Math.min(m.end, m.start + ACTIVATION_MOVE_MS)
  if (inWindow(hi) < ACTIVATION_MOVE_MS) return null
  let lo = m.start
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (inWindow(mid) >= ACTIVATION_MOVE_MS) hi = mid
    else lo = mid
  }
  return hi
}

// checks one machines events against the rules, returns the first thing wrong or null
// the tests use it, and its handy for checking real hardware logs later
// ACTIVE always lasts at least RESTING_DELAY_MS (it starts at a movement) and RESTING that ends in AVAILABLE lasts
// exactly RESTING_COUNTDOWN_MS, a RESTING cut short by movement goes ACTIVE instead
// realSensor relaxes the rules a real node can break: its timing comes from the bridge (bench or gym profile)
// and a lost RESTING packet or a sensor error can give ACTIVE→AVAILABLE, so only order and repeats are checked
export function findViolation(events: readonly { state: MachineState; timestamp: string }[], { realSensor = false } = {}): string | null {
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1]
    const cur = events[i]
    const dt = Date.parse(cur.timestamp) - Date.parse(prev.timestamp)
    if (dt < 0) return `event ${i} is earlier than the one before it`
    if (prev.state === cur.state) return `event ${i} repeats ${cur.state}`
    if (realSensor) continue
    if (prev.state === "ACTIVE" && cur.state === "AVAILABLE") return `event ${i}: ACTIVE→AVAILABLE at ${cur.timestamp}`
    if (prev.state === "RESTING" && cur.state === "AVAILABLE" && dt < RESTING_COUNTDOWN_MS) {
      return `event ${i}: RESTING→AVAILABLE after only ${dt / 1000} s at ${cur.timestamp}`
    }
    if (prev.state === "ACTIVE" && cur.state === "RESTING" && dt < RESTING_DELAY_MS) {
      return `event ${i}: ACTIVE→RESTING after only ${dt / 1000} s at ${cur.timestamp}`
    }
  }
  return null
}
