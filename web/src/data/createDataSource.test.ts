import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { loadEnv } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { dataSourceKind } from "./createDataSource"

const WEB_DIR = fileURLToPath(new URL("../..", import.meta.url))

afterEach(() => {
  vi.unstubAllEnvs()
  delete process.env.VITE_DATA_SOURCE
})

describe("dataSourceKind", () => {
  it.each(["mock", "api", "hybrid", "cloud"] as const)("VITE_DATA_SOURCE=%s gives %s", (kind) => {
    vi.stubEnv("VITE_DATA_SOURCE", kind)
    expect(dataSourceKind()).toBe(kind)
  })

  it("falls back to mock when unset or unknown, never hybrid", () => {
    vi.stubEnv("VITE_DATA_SOURCE", undefined)
    expect(dataSourceKind()).toBe("mock")
    vi.stubEnv("VITE_DATA_SOURCE", "nonsense")
    expect(dataSourceKind()).toBe("mock")
  })
})

// what `vite build` (mode production) reads from the repos .env files, as Vercel builds it
describe("production build env", () => {
  it("no committed .env file is loaded by a production build", () => {
    const committed = execFileSync("git", ["ls-files", "--", ".env*"], { cwd: WEB_DIR, encoding: "utf8" }).split("\n").filter(Boolean)
    const loadedInProduction = [".env", ".env.local", ".env.production", ".env.production.local"]
    expect(committed.filter((f) => loadedInProduction.includes(f))).toEqual([])
  })

  it("VITE_DATA_SOURCE=cloud from the build environment (Vercel) always wins", () => {
    process.env.VITE_DATA_SOURCE = "cloud"
    expect(loadEnv("production", WEB_DIR, "VITE_").VITE_DATA_SOURCE).toBe("cloud")
  })

  it("only `--mode hybrid` (npm run dev:hybrid) picks up .env.hybrid", () => {
    delete process.env.VITE_DATA_SOURCE
    expect(loadEnv("hybrid", WEB_DIR, "VITE_").VITE_DATA_SOURCE).toBe("hybrid")
  })
})
