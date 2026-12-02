// MACHINE PAGE
// Purpose: the dashboard for one machine at /machine/:id

import { ArrowLeft, ChevronDown, TrendingDown, TrendingUp } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { Link, Navigate, useParams } from "react-router"
import { Card } from "../components/Card"
import { ClosedBanner } from "../components/ClosedBanner"
import { NotFoundPage } from "./NotFoundPage"
import { Heatmap } from "../components/Heatmap"
import { LiveStatus } from "../components/LiveStatus"
import { MachineTile } from "../components/MachineTile"
import { SessionLengthHistogram, SessionsPerDayChart, TodayVsTypicalChart } from "../components/machine/Charts"
import { AdminOverride } from "../components/machine/AdminOverride"
import { FirmwareWarning } from "../components/machine/FirmwareWarning"
import { SensorDetails } from "../components/machine/SensorDetails"
import { StateTimeline } from "../components/machine/StateTimeline"
import { StateBadge } from "../components/StateBadge"
import { GROUP_LABELS, KIND_LABELS, LEGACY_IDS, SIMILAR_KINDS } from "../config/gym-layout"
import { MIN_RECORDED_HOURS } from "../config/real-sensors"
import { openStatus } from "../config/gym-hours"
import { useAdminSession, useBridge, useHeatmap, useMachine, useMachineHistory, useMachines, useNow, useSensorHealth, useTodayEvents } from "../hooks"
import { quietestUpcomingBlocks } from "../lib/bestTimes"
import { formatBlock, formatDate, formatDateTime, formatDay, formatDuration, formatPercent, formatRelative, ordinal } from "../lib/format"
import { histogram } from "../lib/histogram"
import { hourlyOccupancy, typicalHourly } from "../lib/hourly"
import { displayStatus } from "../lib/machine"
import { historyExclusions, isFreeNow } from "../lib/eligibility"
import { averageWorkoutSeconds, deriveSessions, median } from "../lib/sessions"
import { BLOCKS, DAY_LABELS, addDays, startOfDay } from "../lib/time"
import { isRealSensor, nowFor, restingTimeoutSecondsFor } from "../lib/timing"
import { inUseIntervals } from "../lib/utilisation"
import type { Machine, MachineStats } from "../types"

const HIST_STEPS = [60, 120, 180, 300, 600, 900]

// dashboard for one machine (Slide 7 but more), stacked on phones and a grid on big screens
export function MachinePage({ adminDetails = false }: { adminDetails?: boolean }) {
  const { id = "" } = useParams()
  const dataNow = useNow(1000)
  const { machine, stats, notFound } = useMachine(id)
  // a real node runs on real time, the simulated ones on the data clock (the demos sim clock)
  const now = machine ? nowFor(machine, dataNow) : dataNow
  const real = !!machine && isRealSensor(machine)
  const bridge = useBridge()
  const { machines } = useMachines()
  const { heatmap } = useHeatmap(id)
  const { events: history } = useMachineHistory(id)
  const todayEvents = useTodayEvents(id)
  const health = useSensorHealth(id)
  const { session } = useAdminSession()

  const minute = Math.floor(now.getTime() / 60_000)
  // maintenance and offline time are left out of the charts (not counted as idle)
  const downtime = useMemo(
    () => (stats ? historyExclusions(id, stats.maintenanceHistory, stats.offlineHistory ?? [], (minute + 1) * 60_000) : []),
    [id, stats, minute],
  )

  // worked out from the raw event stream the same way the backend would
  const derived = useMemo(() => {
    if (!history) return null
    const t = minute * 60_000
    const nowD = new Date(t)
    const from = addDays(startOfDay(nowD), -28).getTime()
    const sessions = deriveSessions(history).filter((s) => Date.parse(s.start) >= from)
    const intervals = inUseIntervals(history, id, from, t, downtime)
    return {
      sessions,
      today: hourlyOccupancy(intervals, downtime, nowD, t),
      typical: typicalHourly(intervals, downtime, nowD),
    }
  }, [history, id, downtime, minute])

  // old links (/machine/M02) go to the renamed machine
  if (notFound && LEGACY_IDS[id.toUpperCase()]) return <Navigate to={`${adminDetails ? "/admin" : ""}/machine/${LEGACY_IDS[id.toUpperCase()]}`} replace />
  if (notFound) return <NotFoundPage />
  if (!machine) {
    return <div className="h-96 animate-pulse rounded-xl bg-white/70 ring-1 ring-black/5" aria-busy="true" aria-label="Loading machine" />
  }

  const weekday = now.toLocaleDateString([], { weekday: "long" })
  const workouts = derived?.sessions.map((s) => s.workoutSeconds) ?? []

  return (
    <div className="space-y-5">
      <Link to={adminDetails ? "/admin/popularity" : "/"} className="inline-flex items-center gap-1 text-sm font-medium text-forest-mid hover:text-forest hover:underline">
        <ArrowLeft size={16} aria-hidden /> {adminDetails ? "Machine popularity" : "Gym floor"}
      </Link>

      <ClosedBanner
        now={now}
        detail={
          real
            ? "This live sensor keeps reporting while the gym is closed, so its state and timeline still update."
            : "Nobody is using machines right now. Today's charts show the hours the gym was open."
        }
      />

      <Header machine={machine} now={now} />

      {session && <AdminOverride key={machine.id} machine={machine} />}

      {!adminDetails && (
          <Card title="Available alternatives" headingID="alt-title">
            <Alternatives machine={machine} machines={machines} />
          </Card>
      )}

      <Disclosure key={`history-${id}-${adminDetails}`} title="Usage history" defaultOpen={adminDetails}>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card title="Usage rates" headingID="usage-title">
            <UsageRates machine={machine} stats={stats} total={machines.length} now={now} showComparison={adminDetails} />
          </Card>

          <Card title="Typical session" headingID="average-title" className="lg:col-span-2">
            <dl><Fact label="Average session" value={stats ? formatDuration(stats.avgWorkoutSeconds) : "…"} /></dl>
          </Card>
          <Card title="Weekly heatmap" headingID="heat-title" className="lg:col-span-2">
            {real && stats?.recording && (
              <p className="mb-2 text-sm font-semibold text-[#1B7234]">
                {stats.recording.since
                  ? `Collecting real data since ${formatDate(stats.recording.since)} · ${stats.recording.hours.toFixed(1)} h recorded`
                  : "No real data recorded yet"}
                <span className="block text-xs font-normal text-stone-600">Built only from what this sensor recorded. Hatched blocks have no data yet.</span>
              </p>
            )}
            {heatmap && heatmap.busiest.value > 0 && (
              <p className="mb-3 text-sm text-stone-700">
                Busiest:{" "}
                <strong>
                  {formatDay(heatmap.busiest.day)} {formatBlock(heatmap.busiest.block)}
                </strong>
                , {formatPercent(heatmap.busiest.value)} of the block in use.
              </p>
            )}
            <Heatmap heatmap={heatmap} now={now} markBusiest caption={`Share of each block ${machine.name} was in use, averaged over 4 weeks`} />
          </Card>

          <Card title="Best times to use" headingID="best-title">
            {machine.maintenance && <p className="mb-3 text-sm text-[#A04A06]">Out of service right now; these are for when it's back.</p>}
            {real && stats?.recording && !stats.recording.enough ? (
              <p className="text-sm text-stone-600">Not enough real data yet to suggest quiet times for this live sensor.</p>
            ) : heatmap ? (
              <BestTimes values={withoutEmptyBlocks(heatmap)} now={now} />
            ) : (
              <ChartSkeleton short />
            )}
          </Card>

          <Card title={`Today vs a typical ${weekday}`} headingID="today-title" className="lg:col-span-2">
            {derived ? <TodayVsTypicalChart today={derived.today} typical={derived.typical} weekday={weekday} /> : <ChartSkeleton />}
            <p className="mt-1 text-xs text-stone-500">
              Share of each hour the machine was occupied (in use or within the {formatDuration(restingTimeoutSecondsFor(machine))} rest timeout).
            </p>
          </Card>

        </div>
      </Disclosure>

      {adminDetails && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card title="Today's timeline" headingID="timeline-title" className="lg:col-span-3">
            <StateTimeline events={todayEvents} now={now} downtime={downtime} realSensor={real} />
          </Card>

          <Card title="Sessions per day" headingID="spd-title" className="lg:col-span-2">
            {stats ? <SessionsPerDayChart data={stats.sessionsPerDay} /> : <ChartSkeleton />}
            {stats && (
              <p className="mt-1 text-sm text-stone-600">
                {stats.sessionsPerDay.reduce((s, d) => s + d.count, 0)} sessions in the last 4 weeks,{" "}
                {(stats.sessionsPerDay.reduce((s, d) => s + d.count, 0) / stats.sessionsPerDay.length).toFixed(1)} a day on average.
              </p>
            )}
          </Card>

          <Card title="Session length" headingID="len-title" className="lg:col-span-2">
            {derived ? (
              workouts.length ? (
                <>
                  <SessionLengthHistogram bins={histogram(workouts, HIST_STEPS, 12)} mean={averageWorkoutSeconds(derived.sessions)} median={median(workouts)} />
                  <p className="mt-1 text-sm text-stone-600">
                    Average <strong>{formatDuration(averageWorkoutSeconds(derived.sessions))}</strong>, median <strong>{formatDuration(median(workouts))}</strong>{" "}
                    over {workouts.length} sessions. Session length runs from the first rep to the end of the last set; the machine stays marked as taken for{" "}
                    {formatDuration(restingTimeoutSecondsFor(machine))} after the last movement.
                  </p>
                </>
              ) : (
                <p className="text-sm text-stone-600">No completed sessions in the last 4 weeks.</p>
              )
            ) : (
              <ChartSkeleton />
            )}
          </Card>

          <Card title="Maintenance history" headingID="maint-title">
            <MaintenanceHistory stats={stats} now={now} />
          </Card>
        </div>
      )}

      <Disclosure key={`sensor-${id}`} title="Sensor details">
        {real ? (
          <SensorDetails machine={machine} recording={stats?.recording ?? bridge?.recording(machine.id)} thresholdG={bridge?.config?.thresholdG} now={now} />
        ) : (
          <p className="text-sm text-stone-600">
            Sensor {(health?.online ?? machine.online) ? "online" : "offline"}
            {health?.lastHeartbeat && <> · Last update {formatRelative(health.lastHeartbeat, now)}</>}
          </p>
        )}
      </Disclosure>
    </div>
  )
}

function Disclosure({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="group overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-black/5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 bg-forest px-4 py-2 text-cream focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mustard [&::-webkit-details-marker]:hidden">
        <h2 className="font-display text-xl tracking-wide sm:text-2xl">{title}</h2>
        <ChevronDown size={20} className="shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      {open && <div className="p-4">{children}</div>}
    </details>
  )
}

function Header({ machine, now }: { machine: Machine; now: Date }) {
  return (
    <section className="overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-black/5" aria-labelledby="machine-title">
      <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-2 lg:items-center">
        <div className="flex items-center gap-4">
          <MachineTile machine={machine} size={88} />
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-wide text-stone-500 uppercase">
              {machine.id} · {GROUP_LABELS[machine.group]}
            </p>
            <h1 id="machine-title" className="font-display text-4xl leading-none text-brown sm:text-5xl">{machine.name}</h1>
          </div>
        </div>
        <div className="space-y-2">
          <LiveStatus machine={machine} now={now} size="lg" compact />
          {machine.timing?.firmwareWarning && <FirmwareWarning text={machine.timing.firmwareWarning} />}
        </div>
      </div>
    </section>
  )
}

function Fact({ label, value, detail, icon }: { label: string; value: string; detail?: string; icon?: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-cream px-3 py-2">
      <dt className="flex items-center gap-1 text-xs font-semibold text-stone-600" aria-hidden={false}>
        {icon && <span aria-hidden>{icon}</span>}
        {label}
      </dt>
      <dd className="mt-0.5 font-display text-2xl leading-none text-forest tabular-nums">{value}</dd>
      {detail && <dd className="mt-1 text-xs text-stone-600">{detail}</dd>}
    </div>
  )
}

function UsageRates({ machine, stats, total, now, showComparison }: { machine: Machine; stats: MachineStats | undefined; total: number; now: Date; showComparison: boolean }) {
  // utilisation covers the 7 am - 9 pm blocks, before 7 am theres nothing to measure today yet
  const notStarted = now.getHours() < BLOCKS[0].startHour
  if (!stats) return <ChartSkeleton short />
  const u = stats.utilisation
  const diff = u.fourWeeks - stats.groupAvgUtilisation
  const rows: [string, number][] = [
    ["Today", u.today],
    ["This week", u.week],
    ["Last 4 weeks", u.fourWeeks],
  ]
  return (
    <div className="space-y-4">
      <dl className="space-y-3">
        {rows.map(([label, v]) => (
          <div key={label}>
            <div className="flex items-baseline justify-between">
              <dt className="text-sm text-stone-700">{label}</dt>
              <dd className="font-display text-3xl leading-none text-forest tabular-nums">
                {label === "Today" && machine.maintenance ? (
                  <span className="text-xl text-[#A04A06]">In maintenance</span>
                ) : label === "Today" && notStarted ? (
                  <span className="text-xl text-stone-500">{openStatus(now).open ? "Starts 7 am" : openStatus(now).text}</span>
                ) : (
                  formatPercent(v)
                )}
              </dd>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-heat-0" aria-hidden>
              <div className="h-full rounded-full bg-forest-mid" style={{ width: formatPercent(v) }} />
            </div>
          </div>
        ))}
      </dl>
      {showComparison && (
        <div className="rounded-lg bg-cream px-3 py-2.5 text-sm text-stone-800">
          {stats.recording && !stats.recording.enough ? (
            <p>
              <strong className="font-display text-2xl text-brown">Collecting data</strong>: not ranked until it has {MIN_RECORDED_HOURS} h of real data (
              {stats.recording.hours.toFixed(1)} h so far)
            </p>
          ) : (
            <p>
              <strong className="font-display text-2xl text-brown">{ordinal(stats.rank)}</strong> busiest of {total} machines
            </p>
          )}
          <p className="mt-1 flex items-center gap-1.5">
            {diff >= 0 ? <TrendingUp size={16} className="text-active" aria-hidden /> : <TrendingDown size={16} className="text-forest-mid" aria-hidden />}
            {Math.abs(Math.round(diff * 100))} pts {diff >= 0 ? "above" : "below"} the {GROUP_LABELS[machine.group]} average (
            {formatPercent(stats.groupAvgUtilisation)})
          </p>
        </div>
      )}
    </div>
  )
}

// blocks with no recorded data dont count as quiet (a real node thats still collecting)
function withoutEmptyBlocks(heatmap: { values: number[][]; coverage?: number[][] }): number[][] {
  const c = heatmap.coverage
  if (!c) return heatmap.values
  return heatmap.values.map((row, d) => row.map((v, b) => (c[d][b] === 0 ? 1 : v)))
}

function BestTimes({ values, now }: { values: number[][]; now: Date }) {
  const best = quietestUpcomingBlocks({ values }, now, 3)
  if (best.length === 0) return <p className="text-sm text-stone-600">No blocks left to suggest.</p>
  return (
    <div>
      <ol className="space-y-2">
        {best.map((b, i) => (
          <li key={`${b.day}-${b.block}-${b.nextWeek}`} className="flex items-center gap-3 rounded-lg bg-cream px-3 py-2">
            <span className="font-display text-3xl leading-none text-mustard">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-stone-900">
                {b.nextWeek ? "Next " : ""}
                {formatDay(DAY_LABELS[b.day])} {formatBlock(BLOCKS[b.block].label)}
              </span>
              <span className="block text-xs text-stone-600">{formatDate(b.start)}</span>
            </span>
            <span className="text-right">
              <span className="block font-display text-2xl leading-none text-forest">{formatPercent(1 - b.value)}</span>
              <span className="block text-[11px] text-stone-500">free</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-stone-500">The quietest blocks left this week, from the 4-week average.</p>
    </div>
  )
}

function Alternatives({ machine, machines }: { machine: Machine; machines: Machine[] }) {
  const related = SIMILAR_KINDS[machine.kind] ?? []
  const alts = machines
    .filter((m) => m.id !== machine.id && isFreeNow(m) && (m.kind === machine.kind || related.includes(m.kind)))
    .sort((a, b) => {
      const rank = (m: Machine) => m.kind === machine.kind ? -1 : related.indexOf(m.kind)
      return rank(a) - rank(b) || a.id.localeCompare(b.id)
    })
    .slice(0, 3)
  if (alts.length === 0) return <p className="text-sm text-stone-600">No similar machines are available right now.</p>
  return (
    <div>
      <ul className="grid gap-2 md:grid-cols-3">
        {alts.map((m) => (
          <li key={m.id}>
            <Link
              to={`/machine/${m.id}`}
              className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-cream focus-visible:outline-2 focus-visible:outline-forest"
            >
              <MachineTile machine={m} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-stone-900">{m.name}</span>
                <span className="block text-xs text-stone-500">{m.kind === machine.kind ? "Same machine type" : `Related exercise · ${KIND_LABELS[m.kind]}`}</span>
              </span>
              <StateBadge state={displayStatus(m)} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function MaintenanceHistory({ stats, now }: { stats: MachineStats | undefined; now: Date }) {
  if (!stats) return <ChartSkeleton short />
  const list = stats.maintenanceHistory
  if (list.length === 0) return <p className="text-sm text-stone-600">No maintenance recorded.</p>
  return (
    <ol className="space-y-3">
      {list.map((r) => {
        const end = r.end ? Date.parse(r.end) : now.getTime()
        return (
          <li key={r.since} className="border-l-4 pl-3" style={{ borderColor: r.end ? "#D6CFC4" : "#F07B1F" }}>
            <p className="text-sm font-semibold text-stone-900">{r.reason}</p>
            <p className="text-xs text-stone-600">
              {formatDateTime(r.since)} → {r.end ? formatDateTime(r.end) : <strong className="text-[#A04A06]">ongoing</strong>}
              {" · "}
              {formatDuration((end - Date.parse(r.since)) / 1000)}
            </p>
            {!r.end && r.expectedBack && <p className="text-xs text-stone-600">Expected back {formatDate(r.expectedBack)}</p>}
          </li>
        )
      })}
    </ol>
  )
}

function ChartSkeleton({ short = false }: { short?: boolean }) {
  return <div className={`${short ? "h-40" : "h-56"} w-full animate-pulse rounded-lg bg-stone-100`} aria-busy="true" />
}
