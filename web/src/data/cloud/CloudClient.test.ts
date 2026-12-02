import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { cloudNodeRow } from "../../types/cloud"
import { CloudClient } from "./CloudClient"
import type { cloudDB, cloudListener } from "./supabaseDB"

const ID = "LE01"
const START = Date.parse("2026-12-02T12:00:00Z")

// one world: true time t, the laptop stamps last_heartbeat with its own clock, the database stamps updated_at with t,
// and the viewing device reads Date.now() as t + deviceSkew
function world({ deviceSkew, laptopSkew = 0, dateHeader = true }: { deviceSkew: number; laptopSkew?: number; dateHeader?: boolean }) {
  let t = START
  let row: cloudNodeRow | null = null
  let listener: cloudListener | null = null
  let bridgeRunning = true

  function write(patch: Partial<cloudNodeRow> = {}) {
    row = {
      machine_id: ID,
      last_heartbeat: new Date(t + laptopSkew).toISOString(),
      state: "AVAILABLE",
      dynamic_g: 0,
      profile: null,
      firmware_warning: null,
      coordinator_connected: true,
      motion: null,
      machine: {
        id: ID,
        state: "AVAILABLE",
        since: new Date(START - 60_000 + laptopSkew).toISOString(),
        sessionStartedAt: null,
        online: true,
        lastHeartbeat: null,
        dynamicG: 0,
        xbeeAddress: null,
        bootId: null,
        revision: null,
        onlineSince: null,
        waiting: false,
        sensorError: false,
        prototype: true,
      } as unknown as cloudNodeRow["machine"],
      ...patch,
      updated_at: new Date(t).toISOString(),
    }
    listener?.node(row)
  }

  const db: cloudDB = {
    nodes: async () => (row ? [row] : []),
    events: async () => [],
    eventBefore: async () => null,
    intervals: async () => [],
    listen(_ids, l) {
      listener = l
      l.status(true)
      return () => (listener = null)
    },
    ...(dateHeader ? { serverOffsetMs: () => -deviceSkew } : {}),
  }

  write() // the bridge was already running when the page opened
  const client = new CloudClient(db, [ID], { realNow: () => t + deviceSkew, monoNow: () => t - START + 1234, checkEveryMs: 1000 })

  // a second at a time: the bridge writes a heartbeat every 5 s while it runs
  async function advance(ms: number) {
    for (let i = 0; i < ms; i += 1000) {
      t += 1000
      if (bridgeRunning && (t - START) % 5000 === 0) write()
      await vi.advanceTimersByTimeAsync(1000)
    }
  }

  return {
    client,
    advance,
    killBridge: () => (bridgeRunning = false), // the laptop just dies, nothing more is written
    ctrlC: () => {
      bridgeRunning = false
      write({ coordinator_connected: false, last_heartbeat: row!.last_heartbeat }) // the bridges clean shutdown write
    },
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("CloudClient liveness with a skewed device clock", () => {
  for (const [label, deviceSkew] of [
    ["2 minutes fast", 120_000],
    ["2 minutes slow", -120_000],
  ] as const) {
    it(`device ${label}: live on first load and while heartbeats arrive, grey within about 20 s after they stop`, async () => {
      const w = world({ deviceSkew })
      w.client.start()
      await w.client.firstLoad
      expect(w.client.getStatus()).toBe("live") // no grey first paint
      for (let s = 0; s < 60; s++) {
        await w.advance(1000)
        expect(w.client.getStatus()).toBe("live")
      }
      w.killBridge()
      await w.advance(15_000)
      expect(w.client.getStatus()).toBe("live")
      await w.advance(7_000)
      expect(w.client.getStatus()).toBe("sensors-offline")
      w.client.stop()
    })

    it(`device ${label}, no readable Date header: live once a heartbeat is seen, grey within about 20 s after they stop`, async () => {
      const w = world({ deviceSkew, dateHeader: false })
      w.client.start()
      await w.client.firstLoad
      await w.advance(6_000)
      for (let s = 0; s < 60; s++) {
        await w.advance(1000)
        expect(w.client.getStatus()).toBe("live")
      }
      w.killBridge()
      await w.advance(15_000)
      expect(w.client.getStatus()).toBe("live")
      await w.advance(7_000)
      expect(w.client.getStatus()).toBe("sensors-offline")
      w.client.stop()
    })
  }

  it("laptop clock 2 minutes off: still live everywhere", async () => {
    const w = world({ deviceSkew: 0, laptopSkew: -120_000 })
    w.client.start()
    await w.client.firstLoad
    expect(w.client.getStatus()).toBe("live")
    await w.advance(30_000)
    expect(w.client.getStatus()).toBe("live")
    w.client.stop()
  })

  it("Ctrl+C on the bridge greys out immediately", async () => {
    const w = world({ deviceSkew: 120_000 })
    w.client.start()
    await w.client.firstLoad
    await w.advance(10_000)
    expect(w.client.getStatus()).toBe("live")
    w.ctrlC()
    expect(w.client.getStatus()).toBe("sensors-offline")
    w.client.stop()
  })

  it("a bridge that died long ago is grey on first load", async () => {
    const w = world({ deviceSkew: -120_000 })
    w.killBridge()
    await w.advance(600_000)
    w.client.start()
    await w.client.firstLoad
    expect(w.client.getStatus()).toBe("sensors-offline")
    w.client.stop()
  })
})
