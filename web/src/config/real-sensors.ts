// REAL SENSOR NODES
// Purpose: settings for the real nodes in hybrid and cloud mode (VITE_DATA_SOURCE=hybrid or cloud)
// which machines are real comes from prototype: true in gym-layout.ts, the MAC mapping lives in bridge/machines.toml
// their timing comes from the bridge (/api/config, read from motion.h), never from here

import type { motionConfig } from "../types"

// hours of recorded real data before a real machine counts in rankings and the planner (lower it for a demo)
export const MIN_RECORDED_HOURS = 24

// reconnect backoff when the bridge cant be reached, doubles from first up to max
export const BRIDGE_RETRY_FIRST_MS = 1000
export const BRIDGE_RETRY_MAX_MS = 30_000

// how often recording hours and offline spans get refetched while connected
export const BRIDGE_REFRESH_MS = 60_000

// how long the first page load waits for the bridge before showing the real machines as offline
export const BRIDGE_FIRST_LOAD_WAIT_MS = 2500

// days of real events kept in the browser, same window as the 4 week history views
export const REAL_HISTORY_DAYS = 29

// cloud mode: a real node is live only while its last heartbeat in Supabase is younger than this
// (the bridge writes it at most every 5 s, so this allows a few missed writes)
export const CLOUD_LIVE_HEARTBEAT_MS = 20_000

// cloud mode: how often the browser re-checks heartbeat ages, a laptop that dies sends nothing so we have to look
export const CLOUD_LIVENESS_CHECK_MS = 2000

// cloud mode: how often nodes and new events are polled while the Realtime channel is down
export const CLOUD_POLL_MS = 5000

// only used until /api/config answers, a bridge that never answers leaves the real machines offline anyway
// the gym profile (pio env esp32dev)
export const FALLBACK_MOTION_CONFIG: motionConfig = {
  restingTimeoutSeconds: 300,
  restingDelaySeconds: 5,
  thresholdG: 0.15,
  offlineAfterSeconds: 16,
  source: "default",
  profile: "gym",
  activationWindowSeconds: 1.5,
  activationMoveSeconds: 0.6,
  firmwareWarnings: [],
}
