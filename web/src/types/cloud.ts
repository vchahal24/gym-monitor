// SUPABASE ROW TYPES
// Purpose: the rows of bridge/supabase/schema.sql as the website reads them in cloud mode (VITE_DATA_SOURCE=cloud)
// column names are snake_case because the schema fixes them

import type { motionConfig } from "./index"
import type { bridgeMachine } from "./bridge"

// state_events, one row per packet the bridge accepted (machine states only are fetched)
export interface cloudEventRow {
  id: number
  machine_id: string
  state: string
  ts: string
}

// offline_intervals: online, offline and sensor_error spells, end null while still open
export interface cloudIntervalRow {
  machine_id: string
  kind: "online" | "offline" | "sensor_error"
  start: string
  end: string | null
}

// nodes, one row per real machine, refreshed by the bridge at most every 5 s
export interface cloudNodeRow {
  machine_id: string
  last_heartbeat: string | null
  state: string | null
  dynamic_g: number | null
  profile: string | null
  firmware_warning: string | null
  coordinator_connected: boolean
  motion: motionConfig | null // the bridges /api/config
  machine: bridgeMachine | null // the bridges /api/machines entry
  updated_at: string
}
