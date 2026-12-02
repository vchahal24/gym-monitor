// ADMIN NAV
// Purpose: the admin sections in sidebar order

import { Activity, BarChart3, Clock, Gauge, Lightbulb, Radio, type LucideIcon } from "lucide-react"

export interface adminSection {
  path: string
  label: string
  icon: LucideIcon
  blurb: string
}

// admin sub pages in sidebar order, paths are relative to /admin
export const ADMIN_SECTIONS: adminSection[] = [
  { path: "overview", label: "Overview", icon: Gauge, blurb: "Key numbers" },
  { path: "popularity", label: "Popularity", icon: BarChart3, blurb: "Which machines get used most" },
  { path: "investments", label: "Investments", icon: Lightbulb, blurb: "Saturated groups and what to buy or rethink" },
  { path: "peak-hours", label: "Peak hours", icon: Clock, blurb: "Busiest blocks and the 4-week trend" },
  { path: "sessions", label: "Sessions", icon: Activity, blurb: "Workout lengths, rests and sessions per day" },
  { path: "sensors", label: "Sensors", icon: Radio, blurb: "Node heartbeats and offline nodes" },
]
