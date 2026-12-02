// ADMIN OVERRIDE
// Purpose: the admin only dropdown on a machine page for fixing a wrong state by hand

import { useState } from "react"
import { useMaintenanceActions, useOverrideActions } from "../../hooks"
import type { Machine, MachineState } from "../../types"

type choice = "NORMAL" | MachineState | "MAINTENANCE"

const CHOICES: { value: choice; label: string }[] = [
  { value: "NORMAL", label: "Normal (follow the sensor)" },
  { value: "AVAILABLE", label: "Available" },
  { value: "ACTIVE", label: "Active" },
  { value: "RESTING", label: "Resting" },
  { value: "MAINTENANCE", label: "Maintenance" },
]

// sets the state with the same admin calls the old machine control and maintenance pages used
// a state is a one-off override, so the sensor carries on from it
export function AdminOverride({ machine }: { machine: Machine }) {
  const overrides = useOverrideActions()
  const maintenance = useMaintenanceActions()
  const [value, setValue] = useState<choice>(machine.maintenance ? "MAINTENANCE" : "NORMAL")
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    setMsg(null)
    try {
      if (value === "MAINTENANCE") {
        if (!machine.maintenance) await maintenance.set(machine.id, { since: new Date().toISOString(), reason: "Set by admin", expectedBack: null })
      } else {
        // every other choice takes it out of maintenance first, overrides are refused while its in maintenance
        if (machine.maintenance) await maintenance.clear(machine.id)
        if (value === "NORMAL") {
          if (machine.override?.mode === "hold") await overrides.release(machine.id)
        } else {
          await overrides.set(machine.id, value, "one-off")
        }
      }
      setMsg("Saved.")
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Couldn't save.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5" aria-labelledby="override-title">
      <h2 id="override-title" className="text-sm font-semibold text-stone-900">
        Override (admin)
      </h2>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="override-state">
          State
        </label>
        <select
          id="override-state"
          value={value}
          onChange={(e) => setValue(e.target.value as choice)}
          className="rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm"
        >
          {CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded-md bg-forest px-3 py-1.5 text-sm font-semibold text-cream hover:bg-forest-mid disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
        {msg && (
          <span role="status" className="text-sm text-stone-700">
            {msg}
          </span>
        )}
      </div>
    </section>
  )
}
