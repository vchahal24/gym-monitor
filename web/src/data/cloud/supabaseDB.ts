// SUPABASE ADAPTER
// Purpose: the few reads and the Realtime feed the cloud client needs, over @supabase/supabase-js
//   1. paged reads of state_events, offline_intervals and nodes (the anon key can only SELECT, RLS in schema.sql)
//   2. a Realtime channel for new state_events and nodes changes
// supabase-js is imported lazily so the mock, api and hybrid builds never load it

// types
import type { SupabaseClient } from "@supabase/supabase-js"
import type { cloudEventRow, cloudIntervalRow, cloudNodeRow } from "../../types/cloud"

const PAGE = 1000 // PostgREST hands back at most 1000 rows per request
const MACHINE_STATES = ["AVAILABLE", "ACTIVE", "RESTING"]
const EVENT_COLUMNS = "id, machine_id, state, ts"

export interface cloudListener {
  event(row: cloudEventRow): void
  node(row: cloudNodeRow): void
  // true once the channel is subscribed, false when it drops (the client then polls)
  status(subscribed: boolean): void
}

// what the cloud client reads, so tests can hand it a fake
export interface cloudDB {
  nodes(machineIDs: readonly string[]): Promise<cloudNodeRow[]>
  // machine state events at or after since, oldest first, every page
  events(machineIDs: readonly string[], since: string): Promise<cloudEventRow[]>
  // the last machine state event before a time, so the starting state is known
  eventBefore(machineID: string, before: string): Promise<cloudEventRow | null>
  // spells still open or ending at or after from
  intervals(machineIDs: readonly string[], from: string): Promise<cloudIntervalRow[]>
  listen(machineIDs: readonly string[], listener: cloudListener): () => void
  // server clock minus this devices clock, from the Date header of the last response (null until one is seen)
  serverOffsetMs?(): number | null
}

// throws the PostgREST error so the client retries
function rowsOf<T>(res: { data: T[] | null; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(`Supabase: ${res.error.message}`)
  return res.data ?? []
}

export function supabaseDB(url: string, anonKey: string): cloudDB {
  let client: Promise<SupabaseClient> | null = null
  let offset: number | null = null
  // every response's Date header gives the server's time, so a device with a wrong clock can still judge ages
  // (whole seconds, so +500 ms for the middle of that second)
  const timedFetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init)
    const server = Date.parse(res.headers.get("date") ?? "")
    if (!Number.isNaN(server)) offset = server + 500 - Date.now()
    return res
  }
  // one client, made on first use
  function db(): Promise<SupabaseClient> {
    client ??= import("@supabase/supabase-js").then((m) =>
      m.createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: timedFetch },
      }),
    )
    return client
  }

  // every page of a query, the range is the only thing that changes between pages
  async function allPages<T>(page: (c: SupabaseClient, lo: number, hi: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
    const c = await db()
    const out: T[] = []
    for (let lo = 0; ; lo += PAGE) {
      const rows = rowsOf(await page(c, lo, lo + PAGE - 1))
      out.push(...rows)
      if (rows.length < PAGE) return out
    }
  }

  return {
    async nodes(machineIDs) {
      const c = await db()
      return rowsOf<cloudNodeRow>(await c.from("nodes").select("*").in("machine_id", [...machineIDs]))
    },

    events(machineIDs, since) {
      return allPages<cloudEventRow>((c, lo, hi) =>
        c
          .from("state_events")
          .select(EVENT_COLUMNS)
          .in("machine_id", [...machineIDs])
          .in("state", MACHINE_STATES)
          .gte("ts", since)
          .order("ts")
          .order("id")
          .range(lo, hi),
      )
    },

    async eventBefore(machineID, before) {
      const c = await db()
      const rows = rowsOf<cloudEventRow>(
        await c
          .from("state_events")
          .select(EVENT_COLUMNS)
          .eq("machine_id", machineID)
          .in("state", MACHINE_STATES)
          .lt("ts", before)
          .order("ts", { ascending: false })
          .order("id", { ascending: false })
          .limit(1),
      )
      return rows[0] ?? null
    },

    intervals(machineIDs, from) {
      return allPages<cloudIntervalRow>((c, lo, hi) =>
        c
          .from("offline_intervals")
          .select("machine_id, kind, start, end")
          .in("machine_id", [...machineIDs])
          .or(`end.is.null,end.gte."${from}"`) // quoted, the timestamp has dots and colons
          .order("start")
          .range(lo, hi),
      )
    },

    listen(machineIDs, listener) {
      let stopped = false
      let unsub = () => {}
      const filter = `machine_id=in.(${machineIDs.join(",")})`
      void db().then((c) => {
        if (stopped) return
        const channel = c
          .channel("gym-real-sensors")
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "state_events", filter }, (p) => listener.event(p.new as cloudEventRow))
          .on("postgres_changes", { event: "*", schema: "public", table: "nodes", filter }, (p) => {
            if (p.new && "machine_id" in p.new) listener.node(p.new as cloudNodeRow)
          })
          .subscribe((status) => listener.status(status === "SUBSCRIBED"))
        unsub = () => void c.removeChannel(channel)
      })
      return () => {
        stopped = true
        unsub()
      }
    },

    serverOffsetMs() {
      return offset
    },
  }
}
