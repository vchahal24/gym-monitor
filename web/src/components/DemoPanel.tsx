// DEMO PANEL
// Purpose: the mock mode demo controls, speed, scenarios, pause and reset

import { FlaskConical, X } from "lucide-react"
import { useEffect, useState } from "react"
import { SPEEDS } from "../data/clock"
import { useDemo, useMachines, useNow } from "../hooks"
import { formatClockLine } from "../lib/format"

const TREADMILL_FALLBACK = "TM01"

// demo controls (mock mode only), hidden until you press Shift+D or the footer button
// doesnt need a login, normal manual control is still admin only
export function DemoPanel() {
  const demo = useDemo()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!demo) return
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault()
        setOpen((o) => !o)
      }
      if (e.key === "Escape") setOpen(false)
    }
    window.addEventListener("keydown", onKey)
    function toggle() {
      return setOpen((o) => !o)
    }
    window.addEventListener("gym-monitor:demo-toggle", toggle)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("gym-monitor:demo-toggle", toggle)
    }
  }, [demo])

  if (!demo || !open) return null
  return <Panel demo={demo} onClose={() => setOpen(false)} />
}

// footer button that opens the panel (mock mode only)
export function DemoButton() {
  const demo = useDemo()
  if (!demo) return null
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event("gym-monitor:demo-toggle"))}
      className="ml-2 inline-flex items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-[11px] font-semibold text-stone-600 hover:bg-white focus-visible:outline-2 focus-visible:outline-forest"
      title="Demo controls (Shift+D)"
    >
      <FlaskConical size={12} aria-hidden /> Demo controls
    </button>
  )
}

// the panel itself, only made once its opened
function Panel({ demo, onClose }: { demo: NonNullable<ReturnType<typeof useDemo>>; onClose: () => void }) {
  const now = useNow(1000)
  const { machines } = useMachines()
  const bc01 = machines.find((m) => m.id === "BC01")
  const brokenTreadmill = machines.find((m) => m.kind === "treadmill" && m.maintenance?.reason.endsWith("(demo)"))
  const treadmill = brokenTreadmill ?? machines.find((m) => m.kind === "treadmill" && !m.maintenance) ?? machines.find((m) => m.id === TREADMILL_FALLBACK)
  const c = demo.controls

  const scenarios: { label: string; run: () => void }[] = [
    { label: "Evening rush", run: () => c.rush() },
    { label: "Quiet morning", run: () => c.quiet(60) },
    {
      label: bc01?.online === false ? "Bicep curl node back online" : "Bicep curl node goes offline",
      run: () => c.setOnline("BC01", bc01?.online === false),
    },
    {
      label: brokenTreadmill ? `Fix ${brokenTreadmill.name}` : "Treadmill breaks",
      run: () => {
        if (brokenTreadmill) c.setMaintenance(brokenTreadmill.id, null)
        else if (treadmill) c.setMaintenance(treadmill.id, "Belt snapped mid-run (demo)")
      },
    },
  ]
  const btn = "rounded border border-stone-300 px-2 py-1 text-sm hover:bg-stone-100 disabled:opacity-40"

  return (
    <aside
      aria-label="Demo controls"
      className="fixed right-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 w-[min(20rem,calc(100vw-1.5rem))] space-y-3 border border-stone-300 bg-white p-3 text-sm print:hidden"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Demo controls</h2>
        <button type="button" onClick={onClose} className="p-1 hover:bg-stone-100" aria-label="Close demo controls">
          <X size={16} aria-hidden />
        </button>
      </div>
      <p className="tabular-nums">{formatClockLine(now)}</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Simulation speed">
        {SPEEDS.map((s) => (
          <button key={s} type="button" aria-pressed={demo.speed === s} onClick={() => demo.setSpeed(s)} className={`${btn} ${demo.speed === s ? "bg-stone-200" : ""}`}>
            {s}×
          </button>
        ))}
        <button type="button" onClick={() => demo.setPaused(!demo.paused)} className={btn}>
          {demo.paused ? "Resume" : "Pause"}
        </button>
        <button type="button" onClick={demo.reset} className={btn}>
          Reset
        </button>
      </div>
      <ul className="space-y-1.5">
        {scenarios.map((s) => (
          <li key={s.label}>
            <button type="button" onClick={s.run} disabled={demo.paused} className={`${btn} w-full text-left`}>
              {s.label}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  )
}
