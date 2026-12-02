// CLOUD CLIENT
// Purpose: the real sensor nodes from Supabase instead of the bridge (VITE_DATA_SOURCE=cloud)
//   1. loads LE01 / LP01's recorded events, intervals and node rows, and retries with backoff when Supabase cant be reached
//   2. follows new events and node updates over Realtime, and polls while the channel is down
//   3. re-checks every heartbeats age every few seconds, so a laptop that just dies still greys its machines out
//      the age is how long since this browser saw the heartbeat change (its own performance.now()), so a device or
//      laptop with a wrong clock still sees the nodes live; only the first load uses the databases clock (updated_at)
// it speaks the same events as BridgeClient, so HybridDataSource builds stats and heatmaps exactly like hybrid mode

// config, lib and types
import {
  BRIDGE_RETRY_FIRST_MS,
  BRIDGE_RETRY_MAX_MS,
  CLOUD_LIVE_HEARTBEAT_MS,
  CLOUD_LIVENESS_CHECK_MS,
  CLOUD_POLL_MS,
  FALLBACK_MOTION_CONFIG,
  REAL_HISTORY_DAYS,
} from "../../config/real-sensors"
import { isNodeLive, mergeEventRows, offlineSpansFromIntervals, recordingFromIntervals, stateEventsFromRows } from "../../lib/cloudHistory"
import { eventsInRange } from "../../lib/realSensors"
import type { bridgeStatus, motionConfig, StateEvent } from "../../types"
import type { bridgeMachine, bridgeRecording, bridgeSpan } from "../../types/bridge"
import type { cloudEventRow, cloudIntervalRow, cloudNodeRow } from "../../types/cloud"
import type { bridgeClientEvent, realSensorClient } from "../hybrid/BridgeClient"
import type { cloudDB } from "./supabaseDB"

const DAY_MS = 86_400_000

export interface cloudClientOptions {
  realNow?: () => number
  monoNow?: () => number // a monotonic clock for heartbeat ages, performance.now() by default
  retryFirstMs?: number
  retryMaxMs?: number
  liveHeartbeatMs?: number
  checkEveryMs?: number
  pollMs?: number
}

// ---------------- CLIENT ----------------

export class CloudClient implements realSensorClient {
  readonly source = "cloud" as const
  readonly firstLoad: Promise<void>

  private status: bridgeStatus = "connecting"
  private listeners = new Set<(e: bridgeClientEvent) => void>()
  private nodes = new Map<string, cloudNodeRow>()
  private live = new Map<string, boolean>()
  private heardAt = new Map<string, number>() // monoNow() when this browser last knew each heartbeat to be fresh
  private eventRows = new Map<string, cloudEventRow[]>() // per machine, oldest first
  private intervals: cloudIntervalRow[] = []
  private config: motionConfig | null = null
  private loaded = false
  private reachable = false // the last request to Supabase worked
  private subscribed = false
  private stopped = true
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private checkTimer: ReturnType<typeof setInterval> | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private unlisten: () => void = () => {}
  private refreshing: Promise<void> | null = null
  private resolveFirst: () => void = () => {}
  private readonly db: cloudDB
  private readonly machineIDs: readonly string[]
  private readonly realNow: () => number
  private readonly monoNow: () => number
  private readonly retryFirstMs: number
  private readonly retryMaxMs: number
  private readonly liveHeartbeatMs: number
  private readonly checkEveryMs: number
  private readonly pollMs: number

  constructor(db: cloudDB, machineIDs: readonly string[], opts: cloudClientOptions = {}) {
    this.db = db
    this.machineIDs = machineIDs
    this.realNow = opts.realNow ?? Date.now
    this.monoNow = opts.monoNow ?? (() => performance.now())
    this.retryFirstMs = opts.retryFirstMs ?? BRIDGE_RETRY_FIRST_MS
    this.retryMaxMs = opts.retryMaxMs ?? BRIDGE_RETRY_MAX_MS
    this.liveHeartbeatMs = opts.liveHeartbeatMs ?? CLOUD_LIVE_HEARTBEAT_MS
    this.checkEveryMs = opts.checkEveryMs ?? CLOUD_LIVENESS_CHECK_MS
    this.pollMs = opts.pollMs ?? CLOUD_POLL_MS
    this.firstLoad = new Promise((resolve) => (this.resolveFirst = resolve))
  }

  start() {
    this.stopped = false
    void this.connect()
  }

  stop() {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.checkTimer) clearInterval(this.checkTimer)
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.retryTimer = this.checkTimer = this.pollTimer = null
    this.unlisten()
    this.unlisten = () => {}
    this.listeners.clear()
  }

  getStatus(): bridgeStatus {
    return this.status
  }

  subscribe(listener: (e: bridgeClientEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---------------- HISTORY (what HybridDataSource asks for) ----------------

  async events(machineId: string, from: Date, to: Date): Promise<StateEvent[]> {
    await this.refresh()
    return eventsInRange(stateEventsFromRows(this.eventRows.get(machineId) ?? []), from.getTime(), to.getTime(), true)
  }

  async offline(machineId: string, from: Date): Promise<bridgeSpan[]> {
    await this.refresh()
    return offlineSpansFromIntervals({
      machineId,
      intervals: this.intervals,
      node: this.nodes.get(machineId),
      live: this.live.get(machineId) ?? false,
      from: from.getTime(),
      now: this.realNow(),
    })
  }

  async recording(): Promise<bridgeRecording> {
    await this.refresh()
    return this.recordingNow()
  }

  // ---------------- CONNECTION ----------------

  // everything in the history window first, then Realtime and the liveness check
  private async connect() {
    try {
      await this.loadAll()
      if (this.stopped) return
      this.loaded = true
      this.attempt = 0
      // liveness before the first picture, so it doesnt go out all grey and flip a moment later
      this.check(false)
      this.emit({ kind: "loaded", data: { config: this.config ?? FALLBACK_MOTION_CONFIG, machines: this.machines(), recording: this.recordingNow(), coordinatorConnected: true } })
      this.check()
      this.listen()
      this.checkTimer ??= setInterval(() => this.check(), this.checkEveryMs)
      this.pollTimer ??= setInterval(() => {
        if (!this.subscribed) void this.poll()
      }, this.pollMs)
    } catch {
      this.retry()
    } finally {
      this.resolveFirst()
    }
  }

  private async loadAll() {
    const now = this.realNow()
    const from = new Date(now - REAL_HISTORY_DAYS * DAY_MS).toISOString()
    const [nodes, intervals, events, ...before] = await Promise.all([
      this.db.nodes(this.machineIDs),
      this.db.intervals(this.machineIDs, from),
      this.db.events(this.machineIDs, from),
      ...this.machineIDs.map((id) => this.db.eventBefore(id, from)),
    ])
    this.reachable = true
    for (const row of nodes) this.takeNode(row)
    this.intervals = intervals
    const byMachine = new Map<string, cloudEventRow[]>(this.machineIDs.map((id) => [id, []]))
    for (const row of [...before.filter((r): r is cloudEventRow => r !== null), ...events]) byMachine.get(row.machine_id)?.push(row)
    for (const [id, rows] of byMachine) this.eventRows.set(id, mergeEventRows([], rows))
  }

  // new events since the last one we have, the intervals and the node rows, one at a time however many callers ask
  private refresh(): Promise<void> {
    if (!this.loaded) return Promise.reject(new Error("Supabase not loaded yet"))
    this.refreshing ??= this.fetchNew().finally(() => (this.refreshing = null))
    return this.refreshing
  }

  private async fetchNew() {
    const now = this.realNow()
    const from = new Date(now - REAL_HISTORY_DAYS * DAY_MS).toISOString()
    let newest = from
    for (const rows of this.eventRows.values()) {
      const last = rows[rows.length - 1]
      if (last && last.ts > newest) newest = new Date(last.ts).toISOString()
    }
    try {
      const [nodes, intervals, events] = await Promise.all([
        this.db.nodes(this.machineIDs),
        this.db.intervals(this.machineIDs, from),
        this.db.events(this.machineIDs, newest),
      ])
      this.setReachable(true)
      for (const row of nodes) this.takeNode(row)
      this.intervals = intervals
      for (const row of events) this.addEvent(row)
      this.check()
    } catch (error) {
      this.setReachable(false)
      throw error
    }
  }

  // Realtime off: nodes and new events every few seconds instead
  private async poll() {
    try {
      await this.refresh()
    } catch {
      // setReachable already said Supabase is gone, the next poll tries again
    }
  }

  private listen() {
    this.unlisten()
    this.unlisten = this.db.listen(this.machineIDs, {
      event: (row) => this.addEvent(row),
      node: (row) => {
        this.takeNode(row)
        this.check()
      },
      status: (subscribed) => {
        const back = subscribed && !this.subscribed
        this.subscribed = subscribed
        // anything that happened while the channel was down
        if (back) void this.poll()
      },
    })
  }

  // Supabase unreachable on the first load, try again after 1 s, 2 s, 4 s … up to the max
  private retry() {
    if (this.stopped) return
    this.reachable = false
    this.setStatus("cloud-offline")
    const wait = Math.min(this.retryMaxMs, this.retryFirstMs * 2 ** this.attempt)
    this.attempt++
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.connect()
    }, wait)
  }

  private setReachable(ok: boolean) {
    if (ok === this.reachable) return
    this.reachable = ok
    this.check()
  }

  // ---------------- LIVENESS ----------------

  // which nodes are live right now, tells HybridDataSource about any that changed, and sets the overall status
  private check(announce = true) {
    if (this.stopped || !this.loaded) return
    const now = this.monoNow()
    for (const id of this.machineIDs) {
      const heard = this.heardAt.get(id)
      const live = this.reachable && isNodeLive(this.nodes.get(id), heard === undefined ? null : now - heard, this.liveHeartbeatMs)
      if ((this.live.get(id) ?? false) === live && this.live.has(id)) continue
      this.live.set(id, live)
      const machine = this.machineOf(id)
      if (announce && machine) this.emit({ kind: "message", msg: { type: "machine", machine } })
    }
    let status: bridgeStatus = "cloud-offline"
    if (this.reachable) status = [...this.live.values()].some(Boolean) ? "live" : "sensors-offline"
    if (announce) this.setStatus(status)
    else this.status = status
  }

  // ---------------- ROWS ----------------

  private takeNode(row: cloudNodeRow) {
    if (!this.machineIDs.includes(row.machine_id)) return
    const before = this.nodes.get(row.machine_id)
    this.nodes.set(row.machine_id, row)
    this.noteHeartbeat(before, row)
    // the newest motion config any node row carries (they all carry the same bridge config)
    if (row.motion) {
      const changed = JSON.stringify(row.motion) !== JSON.stringify(this.config)
      this.config = row.motion
      if (changed && this.loaded) this.emit({ kind: "message", msg: { type: "config", config: row.motion } })
    }
    const machine = this.machineOf(row.machine_id)
    if (this.loaded && machine && JSON.stringify(before) !== JSON.stringify(row)) this.emit({ kind: "message", msg: { type: "machine", machine } })
  }

  // when the heartbeat was last fresh: a heartbeat that changed since the last row (Realtime or a poll) is fresh now
  // the first row has nothing to compare with, so its age comes from updated_at (set by the databases clock on every
  // write) against the servers time from the Date header, so the page doesnt start grey while it waits for a heartbeat
  private noteHeartbeat(before: cloudNodeRow | undefined, row: cloudNodeRow) {
    if (!row.last_heartbeat) return
    const now = this.monoNow()
    if (before) {
      if (row.last_heartbeat !== before.last_heartbeat) this.heardAt.set(row.machine_id, now)
      return
    }
    const serverNow = this.realNow() + (this.db.serverOffsetMs?.() ?? 0)
    const age = serverNow - Date.parse(row.updated_at)
    if (age < this.liveHeartbeatMs) this.heardAt.set(row.machine_id, now - Math.max(0, age))
  }

  // a new state_events row, a real state change goes to HybridDataSource straight away
  private addEvent(row: cloudEventRow) {
    const rows = this.eventRows.get(row.machine_id)
    if (!rows || rows.some((r) => r.id === row.id)) return
    const before = stateEventsFromRows(rows)
    const merged = mergeEventRows(rows, [row])
    this.eventRows.set(row.machine_id, merged)
    const after = stateEventsFromRows(merged)
    const latest = after[after.length - 1]
    if (!this.loaded || after.length === before.length || latest.timestamp !== new Date(row.ts).toISOString()) return
    const machine = this.machineAfter(row.machine_id, latest)
    if (machine) this.emit({ kind: "message", msg: { type: "state", event: latest, machine } })
  }

  // ---------------- VIEWS ----------------

  // the bridges machine view from the nodes row, online from the liveness rule rather than the bridges own flag
  // (the bridge cant say a dead laptop is offline). a stale node isnt in sensor error or waiting, its just offline
  private machineOf(id: string): bridgeMachine | null {
    const row = this.nodes.get(id)
    if (!row?.machine) return null
    const live = this.live.get(id) ?? false
    return {
      ...row.machine,
      online: live && row.machine.online,
      lastHeartbeat: row.last_heartbeat,
      dynamicG: row.dynamic_g,
      sensorError: live && row.machine.sensorError,
      waiting: live && row.machine.waiting,
    }
  }

  // a node right after a state change, before its nodes row catches up (the same session rule as the bridges tracker)
  private machineAfter(id: string, event: StateEvent): bridgeMachine | null {
    const m = this.machineOf(id)
    if (!m) return null
    let sessionStartedAt = m.sessionStartedAt
    if (event.state === "AVAILABLE") sessionStartedAt = null
    else if (event.state === "ACTIVE" && m.state === "AVAILABLE") sessionStartedAt = event.timestamp
    return { ...m, state: event.state, since: event.timestamp, sessionStartedAt }
  }

  private machines(): bridgeMachine[] {
    return this.machineIDs.map((id) => this.machineOf(id)).filter((m): m is bridgeMachine => m !== null)
  }

  private recordingNow(): bridgeRecording {
    return recordingFromIntervals({
      machineIDs: this.machineIDs,
      intervals: this.intervals,
      events: new Map(this.machineIDs.map((id) => [id, stateEventsFromRows(this.eventRows.get(id) ?? [])])),
      nodes: this.nodes,
      live: this.live,
      now: this.realNow(),
    })
  }

  // ---------------- MESSAGES ----------------

  private setStatus(status: bridgeStatus) {
    if (status === this.status) return
    this.status = status
    this.emit({ kind: "status", status })
  }

  private emit(e: bridgeClientEvent) {
    for (const l of [...this.listeners]) l(e)
  }
}
