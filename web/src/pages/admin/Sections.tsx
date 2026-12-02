// ADMIN SECTION PAGES
// Purpose: the simple admin pages, overview, popularity, investments, peak hours, sessions and sensors

import { ArrowRight } from "lucide-react"
import { liveCounts, reportingLine } from "../../lib/eligibility"
import { Link } from "react-router"
import { PopularitySection } from "../../components/admin/Popularity"
import { PeakHoursSection, RecommendationsSection, SaturationSection, SensorHealthSection, SessionInsightsSection } from "../../components/admin/Sections"
import { Card } from "../../components/Card"
import { formatBlock, formatDay, formatPercent } from "../../lib/format"
import { useAdmin } from "./context"
import { ADMIN_SECTIONS } from "./nav"

function Loading({ label = "Crunching four weeks of data" }: { label?: string }) {
  return <div className="h-80 animate-pulse rounded-xl bg-white/70 ring-1 ring-black/5" aria-busy="true" aria-label={label} />
}

export function OverviewPage() {
  const { view, machines } = useAdmin()
  const live = liveCounts(machines)
  const offline = machines.filter((m) => !m.online).length
  const avgUtil = view ? view.rows.reduce((s, r) => s + r.utilisation, 0) / Math.max(1, view.rows.length) : null
  const thisWeek = view?.trend.at(-1)
  const stats: { label: string; value: string; sub: string; to: string }[] = [
    { label: "In use now", value: `${live.inUse} / ${live.reporting}`, sub: reportingLine(live), to: "/" },
    { label: "4-week utilisation", value: avgUtil === null ? "…" : formatPercent(avgUtil), sub: "average machine, 7 am – 9 pm", to: "/admin/popularity" },
    {
      label: "Busiest block",
      value: view ? `${formatDay(view.heatmap.busiest.day)} ${formatBlock(view.heatmap.busiest.block)}` : "…",
      sub: view ? `${formatPercent(view.heatmap.busiest.value)} of machines in use` : "",
      to: "/admin/peak-hours",
    },
    { label: "This week so far", value: thisWeek ? formatPercent(thisWeek.utilisation) : "…", sub: "gym-wide utilisation", to: "/admin/peak-hours" },
    {
      label: "Sensor nodes",
      value: `${machines.length - offline} / ${machines.length}`,
      sub: offline ? `${offline} offline` : "all online",
      to: "/admin/sensors",
    },
  ]
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {stats.map((s) => (
          <li key={s.label}>
            <Link
              to={s.to}
              className="block h-full rounded-xl bg-white p-3.5 shadow-sm ring-1 ring-black/5 hover:ring-forest focus-visible:outline-2 focus-visible:outline-forest"
            >
              <p className="text-xs font-semibold tracking-wide text-stone-600 uppercase">{s.label}</p>
              <p className="font-display text-3xl leading-tight text-forest sm:text-4xl">{s.value}</p>
              <p className="text-xs text-stone-600">{s.sub}</p>
            </Link>
          </li>
        ))}
      </ul>
      <Card title="Sections" headingID="ov-sections">
        <ul className="divide-y divide-stone-100">
          {ADMIN_SECTIONS.slice(1).map((s) => (
            <li key={s.path}>
              <Link to={`/admin/${s.path}`} className="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-forest">
                <s.icon size={18} className="text-forest" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-stone-900">{s.label}</span>
                  <span className="block text-xs text-stone-600">{s.blurb}</span>
                </span>
                <ArrowRight size={16} className="text-stone-400 group-hover:text-forest" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

export function PopularityPage() {
  const { view } = useAdmin()
  return view ? <PopularitySection rows={view.rows} kinds={view.kinds} /> : <Loading />
}

export function InvestmentsPage() {
  const { view } = useAdmin()
  if (!view) return <Loading />
  return (
    <>
      <RecommendationsSection recs={view.recs} />
      <SaturationSection kinds={view.kinds} />
    </>
  )
}

export function PeakHoursPage() {
  const { view, now } = useAdmin()
  return view ? <PeakHoursSection heatmap={view.heatmap} trend={view.trend} now={now} /> : <Loading />
}

export function SessionsPage() {
  const { view } = useAdmin()
  return view ? <SessionInsightsSection perDay={view.perDay} rests={view.rests} /> : <Loading />
}

export function SensorsPage() {
  const { health, now } = useAdmin()
  return <SensorHealthSection machines={health} now={now} />
}
