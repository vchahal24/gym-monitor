// STATE MACHINE TIMING
// Purpose: the sensor node state machine timings (docs/DATA_CONTRACT.md §0)
// these are the timings of the SIMULATED machines (the mock and the 29 simulated machines in hybrid mode)
// they follow the same rules as hardware/include/motion.h (the gym profile, pio env esp32dev)
// the real nodes (LE01, LP01) get their values from the bridge (/api/config, read from motion.h),
// so the firmware can change without touching this file (both side by side in docs/DATA_CONTRACT.md §0)
//   AVAILABLE → ACTIVE     movement in the last ACTIVATION_WINDOW_SECONDS adds up to ≥ ACTIVATION_MOVE_SECONDS
//   ACTIVE    → RESTING    no movement for RESTING_DELAY_SECONDS, shorter pauses between reps stay ACTIVE
//   RESTING   → ACTIVE     any movement, the timeout starts again from that movement
//   RESTING   → AVAILABLE  RESTING_TIMEOUT_SECONDS after the last movement (so RESTING lasts timeout - delay)
//   ACTIVE    → AVAILABLE  never

export const ACTIVATION_WINDOW_SECONDS = 1.5
export const ACTIVATION_MOVE_SECONDS = 0.6
export const RESTING_DELAY_SECONDS = 5
export const RESTING_TIMEOUT_SECONDS = 300

export const ACTIVATION_WINDOW_MS = ACTIVATION_WINDOW_SECONDS * 1000
export const ACTIVATION_MOVE_MS = ACTIVATION_MOVE_SECONDS * 1000
export const RESTING_DELAY_MS = RESTING_DELAY_SECONDS * 1000
export const RESTING_TIMEOUT_MS = RESTING_TIMEOUT_SECONDS * 1000
// from the RESTING event to AVAILABLE, what a RESTING countdown starts at
export const RESTING_COUNTDOWN_MS = RESTING_TIMEOUT_MS - RESTING_DELAY_MS
