// CLOUD HISTORY
// Purpose: turns the Supabase rows (bridge/supabase/schema.sql) into what the bridge serves, for cloud mode
//   1. liveness: is a real node live, from its heartbeat age and the coordinator flag
//   2. state events: machine states only, repeats from rejoins and reboots dropped (like the bridges store.state_events)
//   3. offline spans and recording hours, worked out the same way as the bridges offline_spans and recording
// the bridge isnt running when the website reads these, so everything it would have worked out happens here

// types
import type { bridgeRecording, bridgeSpan } from "../types/bridge"
import type { cloudEventRow, cloudIntervalRow, cloudNodeRow } from "../types/cloud"
import type { StateEvent } from "../types"

const MACHINE_STATES = ["AVAILABLE", "ACTIVE", "RESTING"]

// a real node is live when its heartbeat was fresh recently and the bridge says the coordinator is plugged in
// heardAgoMs is how long ago this browser last knew the heartbeat to be fresh (null = never), measured on its own
// monotonic clock, so neither the laptops clock nor the viewers clock matters
// no message arrives when the laptop just dies, so the caller keeps asking this every few seconds
export function isNodeLive(row: cloudNodeRow | undefined, heardAgoMs: number | null, liveHeartbeatMs: number): boolean {
  if (!row?.last_heartbeat || !row.coordinator_connected || heardAgoMs === null) return false
  return heardAgoMs < liveHeartbeatMs
}

// state_events rows (sorted by ts then id) as contract StateEvents, a state repeated by a rejoin or reboot is dropped
export function stateEventsFromRows(rows: readonly cloudEventRow[]): StateEvent[] {
  const out: StateEvent[] = []
  for (const r of rows) {
    if (!MACHINE_STATES.includes(r.state)) continue
    if (out.length && out[out.length - 1].state === r.state) continue
    out.push({ machineId: r.machine_id, state: r.state as StateEvent["state"], timestamp: new Date(r.ts).toISOString() })
  }
  return out
}

// sorts and de-duplicates event rows by id, oldest first
export function mergeEventRows(base: readonly cloudEventRow[], extra: readonly cloudEventRow[]): cloudEventRow[] {
  const byID = new Map<number, cloudEventRow>()
  for (const r of base) byID.set(r.id, r)
  for (const r of extra) byID.set(r.id, r)
  return [...byID.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.id - b.id)
}

// where an open interval ends for now: still going while the node is live, else at its last heartbeat
// for example, the laptop died at 3 pm: its online interval never got closed, so it stops at the 3 pm heartbeat
function openEnd(start: number, node: cloudNodeRow | undefined, live: boolean, now: number): number {
  if (live) return now
  const last = node?.last_heartbeat ? Date.parse(node.last_heartbeat) : start
  return Math.min(now, Math.max(start, last))
}

// when recording started: the earliest spell the bridge ever uploaded, null when there are none
export function recordingStartedAt(intervals: readonly cloudIntervalRow[]): number | null {
  let first: number | null = null
  for (const r of intervals) {
    const t = Date.parse(r.start)
    if (first === null || t < first) first = t
  }
  return first
}

export interface spanInput {
  machineId: string
  intervals: readonly cloudIntervalRow[] // every machine, filtered here
  node: cloudNodeRow | undefined
  live: boolean
  from: number
  now: number
}

// every span without good data since recording started, the bridges offline_spans:
//   gaps between online spells are "offline" when an offline spell overlaps them, else "not_recording" (bridge not running)
//   sensor_error spells are added on top
// the last gap stays open (end null) while the node isnt live
export function offlineSpansFromIntervals(x: spanInput): bridgeSpan[] {
  const { machineId, node, live, now } = x
  const started = recordingStartedAt(x.intervals)
  if (started === null) return []
  const lo = Math.max(x.from, started)
  const hi = now
  if (hi <= lo) return []
  const own = x.intervals.filter((r) => r.machine_id === machineId)
  function spellsOf(kind: cloudIntervalRow["kind"]): [number, number][] {
    const out: [number, number][] = []
    for (const r of own) {
      if (r.kind !== kind) continue
      const s = Date.parse(r.start)
      const e = r.end ? Date.parse(r.end) : openEnd(s, node, live, now)
      if (e >= lo && s <= hi) out.push([s, e])
    }
    return out.sort((a, b) => a[0] - b[0])
  }
  const online = spellsOf("online")
  const offline = spellsOf("offline")

  // the gaps between online spells
  const gaps: [number, number | null][] = []
  let cursor = lo
  for (const [s, e] of online) {
    if (s > cursor) gaps.push([cursor, Math.min(s, hi)])
    cursor = Math.max(cursor, e)
  }
  if (cursor < hi) gaps.push([cursor, live ? hi : null])

  const iso = (t: number) => new Date(t).toISOString()
  const out: bridgeSpan[] = gaps.map(([a, b]) => {
    const end = b ?? now
    const wasOffline = offline.some(([s, e]) => s < end && e > a)
    return { since: iso(a), end: b === null ? null : iso(b), reason: wasOffline ? "offline" : "not_recording" }
  })
  for (const r of own) {
    if (r.kind !== "sensor_error") continue
    const s = Date.parse(r.start)
    const e = r.end ? Date.parse(r.end) : null
    if ((e ?? now) < lo || s > hi) continue
    out.push({ since: iso(Math.max(s, lo)), end: e === null ? null : iso(e), reason: "sensor_error" })
  }
  return out.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}

export interface recordingInput {
  machineIDs: readonly string[]
  intervals: readonly cloudIntervalRow[]
  events: ReadonlyMap<string, readonly StateEvent[]>
  nodes: ReadonlyMap<string, cloudNodeRow>
  live: ReadonlyMap<string, boolean>
  now: number
}

// the bridges /api/recording: hours of good data per machine (online minus sensor error)
export function recordingFromIntervals(x: recordingInput): bridgeRecording {
  const started = recordingStartedAt(x.intervals)
  const machines = x.machineIDs.map((machineId) => {
    const node = x.nodes.get(machineId)
    const live = x.live.get(machineId) ?? false
    let goodMs = 0
    for (const r of x.intervals) {
      if (r.machine_id !== machineId || r.kind === "offline") continue
      const s = Date.parse(r.start)
      const e = r.end ? Date.parse(r.end) : openEnd(s, node, live, x.now)
      goodMs += (r.kind === "online" ? 1 : -1) * Math.max(0, e - s)
    }
    const first = x.events.get(machineId)?.[0]?.timestamp ?? null
    return { machineId, hours: Math.round((Math.max(0, goodMs) / 3_600_000) * 1000) / 1000, firstEventAt: first }
  })
  return {
    startedAt: new Date(started ?? x.now).toISOString(),
    now: new Date(x.now).toISOString(),
    machines,
  }
}
