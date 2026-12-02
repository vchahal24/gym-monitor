// ADMIN LAYOUT
// Purpose: the /admin shell, header, sidebar or section picker, and the shared admin data

import { LogOut } from "lucide-react"
import { useMemo } from "react"
import { NavLink, Outlet, useLocation, useNavigate } from "react-router"
import { useAdminData, useAdminSession, useAllSensorHealth, useMachines, useNow } from "../../hooks"
import { computeAdminView } from "../../lib/adminView"
import type { adminContext } from "./context"
import { ADMIN_SECTIONS } from "./nav"

// shell for /admin/*, header, sidebar (desktop) or a section picker (phone), guarded by <RequireAdmin>
export function AdminLayout() {
  const now = useNow(5000)
  const { session, logout, isMock } = useAdminSession()
  const { data, error } = useAdminData()
  const { machines } = useMachines()
  const health = useAllSensorHealth()
  const view = useMemo(() => (data ? computeAdminView(data) : null), [data])
  const location = useLocation()
  const navigate = useNavigate()
  const current = ADMIN_SECTIONS.find((s) => location.pathname.startsWith(`/admin/${s.path}`)) ?? ADMIN_SECTIONS[0]

  const ctx: adminContext = {
    now,
    view,
    raw: data,
    error,
    machines,
    health,
    isMock,
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold tracking-wide text-stone-500 uppercase">Owner dashboard</p>
          <h1 className="font-display text-4xl leading-none text-brown sm:text-5xl">{current.label}</h1>
          <p className="mt-1 text-sm text-stone-600">
            {current.blurb}. Last 4 weeks of sensor data{isMock ? " (simulated)" : ""}.
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm text-stone-700">
          <span className="hidden sm:inline">
            Signed in as <strong>{session?.username}</strong>
            {isMock && <span className="ml-1 rounded bg-[#FCF3D2] px-1.5 py-0.5 text-xs font-semibold text-[#5C4300]">demo login</span>}
          </span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-semibold hover:bg-cream focus-visible:outline-2 focus-visible:outline-forest"
          >
            <LogOut size={15} aria-hidden /> Log out
          </button>
        </div>
      </div>

      {/* phone: a section picker */}
      <label className="block lg:hidden">
        <span className="sr-only">Admin section</span>
        <select
          value={current.path}
          onChange={(e) => navigate(`/admin/${e.target.value}`)}
          className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 font-semibold text-stone-900"
        >
          {ADMIN_SECTIONS.map((s) => (
            <option key={s.path} value={s.path}>
              {s.label}
            </option>
          ))}
        </select>
      </label>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[13rem_1fr]">
        <nav aria-label="Admin sections" className="hidden lg:block">
          <ul className="sticky top-4 space-y-0.5 rounded-xl bg-white p-2 shadow-sm ring-1 ring-black/5">
            {ADMIN_SECTIONS.map((s) => (
              <li key={s.path}>
                <NavLink
                  to={`/admin/${s.path}`}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-forest ${
                      isActive ? "bg-forest text-cream" : "text-stone-700 hover:bg-cream"
                    }`
                  }
                >
                  <s.icon size={16} aria-hidden /> {s.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-5">
          {error && (
            <p role="alert" className="rounded-lg bg-[#FBE4E4] px-4 py-3 text-sm text-active">
              Couldn't load dashboard data: {error.message}
            </p>
          )}
          <Outlet context={ctx} />
        </div>
      </div>
    </div>
  )
}
