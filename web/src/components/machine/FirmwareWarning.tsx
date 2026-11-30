// FIRMWARE WARNING
// Purpose: the note on a real machine whose node doesnt behave like the bridges firmware profile (hybrid mode only)

import { TriangleAlert } from "lucide-react"

// the bridge saw this node time its states like another profile (say it still runs the old firmware),
// so the RESTING countdown may be off until the node is reflashed or the bridge restarted with --profile
export function FirmwareWarning({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg bg-[#FDF1DC] px-3 py-2 text-xs font-semibold text-[#7A4A06]" role="note">
      <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden />
      <span>Firmware may not match the bridge, so the countdown may be wrong. {text}</span>
    </p>
  )
}
