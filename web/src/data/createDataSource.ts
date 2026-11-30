// DATA SOURCE PICKER
// Purpose: makes the mock, api, hybrid or cloud data source depending on VITE_DATA_SOURCE

import { GYM_LAYOUT } from "../config/gym-layout"
import { ApiDataSource } from "./ApiDataSource"
import { CloudClient } from "./cloud/CloudClient"
import { supabaseDB } from "./cloud/supabaseDB"
import type { clockType } from "./clock"
import type { DataSource } from "./DataSource"
import { HybridDataSource } from "./hybrid/HybridDataSource"
import { MockDataSource } from "./mock/MockDataSource"

export type dataSourceKindType = "mock" | "api" | "hybrid" | "cloud"

// mock, api, hybrid or cloud from VITE_DATA_SOURCE, mock if its not set (or not one of those)
export function dataSourceKind(): dataSourceKindType {
  const kind = (import.meta.env.VITE_DATA_SOURCE ?? "mock").toLowerCase()
  return kind === "api" || kind === "hybrid" || kind === "cloud" ? kind : "mock"
}

// true when the demos sim clock drives (part of) the data
export function usesSimClock(): boolean {
  return dataSourceKind() !== "api"
}

// clock drives the mock simulation (all of it in mock mode, the simulated machines in hybrid and cloud mode), api mode ignores it
// cloud is hybrid with the real nodes read from Supabase (the anon key is public, RLS keeps it read only)
export function createDataSource(clock?: clockType): DataSource {
  const apiURL = import.meta.env.VITE_API_URL ?? "http://localhost:8000"
  const kind = dataSourceKind()
  const sim = clock ? { now: clock.now } : {}
  if (kind === "api") return new ApiDataSource(apiURL)
  if (kind === "hybrid") return new HybridDataSource({ apiURL, ...sim })
  if (kind === "cloud") {
    const url = import.meta.env.VITE_SUPABASE_URL ?? ""
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ""
    // without them the real machines just stay "Sensors offline", so say why where a developer looks
    if (!url || !anonKey) console.warn("cloud mode needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (web/.env.cloud or the Vercel env vars)")
    const db = supabaseDB(url, anonKey)
    const real = GYM_LAYOUT.filter((l) => l.prototype).map((l) => l.id)
    return new HybridDataSource({ apiURL, ...sim, sensorClient: new CloudClient(db, real) })
  }
  return new MockDataSource(sim)
}
