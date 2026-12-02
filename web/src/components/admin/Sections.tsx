// ADMIN SECTIONS
// Purpose: the chart heavy admin sections, recommendations, saturation, peak hours, sessions and sensors

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { kindPlural } from "../../config/gym-layout"
import type { kindRow, recommendation, restInsightsType } from "../../lib/admin"
import { formatBlock, formatDay, formatPercent, formatRelative } from "../../lib/format"
import { BLOCKS, DAY_LABELS } from "../../lib/time"
import type { Heatmap as HeatmapData, Machine } from "../../types"
import { Card } from "../Card"
import { Heatmap } from "../Heatmap"
import { MachineTile } from "../MachineTile"

const AXIS = { fontSize: 12, fill: "#57534e" }
const GRID = "#E7E2D8"
const BAR = "#1E7A4C"

const REC_HEADINGS: { type: recommendation["type"]; heading: string }[] = [
  { type: "buy", heading: "Buy more" },
  { type: "replace", heading: "Low use" },
  { type: "service", heading: "Service" },
]

// buy / replace / service suggestions
export function RecommendationsSection({ recs }: { recs: recommendation[] }) {
  return (
    <Card title="Investment recommendations" headingID="rec-title">
      {recs.length === 0 ? (
        <p className="text-sm text-stone-700">Nothing to suggest right now.</p>
      ) : (
        <div className="space-y-4">
          {REC_HEADINGS.map(({ type, heading }) => {
            const list = recs.filter((r) => r.type === type)
            if (list.length === 0) return null
            return (
              <div key={type}>
                <h3 className="text-sm font-semibold text-stone-900">{heading}</h3>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-stone-700">
                  {list.map((r) => (
                    <li key={r.title}>
                      {r.title}. {r.detail}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

// how often every machine of a kind was taken at once, weekdays 5-7 pm
export function AllTakenSection({ kinds }: { kinds: kindRow[] }) {
  const multi = kinds.filter((k) => k.units.length >= 2).sort((x, y) => y.weekdayEvening - x.weekdayEvening)
  return (
    <Card title="Supply vs Demand" headingID="sat-title">
      <p className="mb-3 text-sm text-stone-700">All machines taken: how often every machine of this type was in use at the same time (weekdays 5–7 pm).</p>
      {multi.length === 0 ? (
        <p className="text-sm text-stone-700">No machine type has more than one unit.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[360px] text-sm">
            <caption className="sr-only">All machines taken, weekdays 5–7 pm</caption>
            <tbody className="divide-y divide-stone-100">
              {multi.map((k) => (
                <tr key={k.kind}>
                  <th scope="row" className="py-1.5 text-left font-medium text-stone-800">
                    {kindPlural(k.kind)} ×{k.units.length}
                  </th>
                  <td className="w-1/2 py-1.5">
                    <div className="h-2.5 overflow-hidden rounded-full bg-heat-0" aria-hidden>
                      <div className="h-full rounded-full bg-forest-mid" style={{ width: formatPercent(k.weekdayEvening) }} />
                    </div>
                  </td>
                  <td className="py-1.5 pl-3 text-right font-semibold tabular-nums">{formatPercent(k.weekdayEvening)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

// whole gym heatmap + the 4 week trend
export function PeakHoursSection({ heatmap, trend, now }: { heatmap: HeatmapData; trend: { label: string; utilisation: number }[]; now: Date }) {
  // the quietest block of the week
  let quiet = { d: 0, b: 0, v: Infinity }
  for (let d = 0; d < heatmap.values.length; d++) {
    for (let b = 0; b < heatmap.values[d].length; b++) {
      const v = heatmap.values[d][b]
      if (v < quiet.v) quiet = { d, b, v }
    }
  }
  return (
    <Card title="Peak hours" headingID="peak-title">
      <div className="mb-4 grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-cream px-3 py-2">
          <p className="text-xs font-semibold text-stone-600 uppercase">Busiest block</p>
          <p className="font-display text-2xl text-forest">
            {formatDay(heatmap.busiest.day)} {formatBlock(heatmap.busiest.block)}
          </p>
          <p className="text-xs text-stone-600">{formatPercent(heatmap.busiest.value)} of machines in use</p>
        </div>
        <div className="rounded-lg bg-cream px-3 py-2">
          <p className="text-xs font-semibold text-stone-600 uppercase">Quietest block</p>
          <p className="font-display text-2xl text-forest">
            {formatDay(DAY_LABELS[quiet.d])} {formatBlock(BLOCKS[quiet.b].label)}
          </p>
          <p className="text-xs text-stone-600">{formatPercent(quiet.v)} of machines in use</p>
        </div>
      </div>
      <Heatmap heatmap={heatmap} now={now} markBusiest caption="Share of the gym's machines in use, by weekday and block, averaged over 4 weeks" />
      <h3 className="mt-5 mb-1 text-sm font-semibold text-stone-800">Gym-wide utilisation by week</h3>
      <div className="h-44">
        <ResponsiveContainer>
          <BarChart data={trend} margin={{ top: 16, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} />
            <YAxis tickFormatter={(v: number) => formatPercent(v)} tick={AXIS} axisLine={false} tickLine={false} width={44} />
            <Tooltip
              formatter={(v) => [formatPercent(Number(v)), "Utilisation"]}
              cursor={{ fill: "rgb(0 0 0 / 0.04)" }}
              contentStyle={{ borderRadius: 8, fontSize: 13 }}
            />
            <Bar
              dataKey="utilisation"
              fill={BAR}
              radius={[4, 4, 0, 0]}
              maxBarSize={56}
              isAnimationActive={false}
              label={{ position: "top", fontSize: 12, fill: "#44403c", formatter: (v: unknown) => formatPercent(Number(v)) }}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

// sessions per day and how long people rest between sets
export function SessionInsightsSection({ perDay, rests }: { perDay: { date: string; count: number }[]; rests: restInsightsType }) {
  const days = perDay.map((d) => ({ ...d, label: new Date(`${d.date}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" }) }))
  return (
    <Card title="Session insights" headingID="sess-title">
      <h3 className="text-sm font-semibold text-stone-800">Sessions per day, whole gym</h3>
      <div className="h-48">
        <ResponsiveContainer>
          <LineChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval={6} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} width={44} allowDecimals={false} />
            <Tooltip formatter={(v) => [String(v), "Sessions"]} contentStyle={{ borderRadius: 8, fontSize: 13 }} />
            <Line dataKey="count" stroke={BAR} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <h3 className="mt-5 text-sm font-semibold text-stone-800">Rests between sets</h3>
      <div className="mt-2 h-40">
        <ResponsiveContainer>
          <BarChart data={rests.buckets} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} width={44} allowDecimals={false} />
            <Tooltip formatter={(v) => [String(v), "Rests"]} cursor={{ fill: "rgb(0 0 0 / 0.04)" }} contentStyle={{ borderRadius: 8, fontSize: 13 }} />
            <Bar dataKey="count" fill={BAR} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

// every node, online or not, and its last heartbeat
export function SensorHealthSection({ machines, now }: { machines: Machine[] | undefined; now: Date }) {
  if (!machines)
    return (
      <Card title="Sensor health" headingID="sensor-title">
        <p className="text-sm text-stone-600">Loading…</p>
      </Card>
    )
  const online = machines.filter((m) => m.online).length
  const sorted = [...machines].sort((a, b) => Number(a.online) - Number(b.online) || a.id.localeCompare(b.id))
  return (
    <Card title="Sensor health" headingID="sensor-title">
      <p className="mb-3 text-sm text-stone-700">
        <strong>{online}</strong> of {machines.length} nodes online. A node is marked offline after 90 s without a packet (sent every 30 s).
      </p>
      <div className="max-h-[26rem] overflow-y-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-white text-xs text-stone-600">
            <tr className="border-b border-stone-200">
              <th scope="col" className="py-1.5 text-left">
                Node
              </th>
              <th scope="col" className="py-1.5 text-left">
                Status
              </th>
              <th scope="col" className="py-1.5 text-right">
                Last heartbeat
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {sorted.map((m) => (
              <tr key={m.id}>
                <td className="py-1.5">
                  <span className="flex items-center gap-2">
                    <MachineTile machine={m} size={24} />
                    <span>
                      <span className="font-semibold">{m.id}</span> {m.name}
                      {m.prototype && <span className="ml-1.5 rounded bg-forest px-1 py-px text-[10px] font-bold text-cream">PROTOTYPE</span>}
                    </span>
                  </span>
                </td>
                <td className="py-1.5">
                  <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${m.online ? "text-[#1B7234]" : "text-active"}`}>
                    <span className={`size-2 rounded-full ${m.online ? "bg-available" : "bg-active"}`} aria-hidden />
                    {m.online ? "Online" : "Offline"}
                  </span>
                </td>
                <td className="py-1.5 text-right text-xs text-stone-600 tabular-nums">{m.lastHeartbeat ? formatRelative(m.lastHeartbeat, now) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
