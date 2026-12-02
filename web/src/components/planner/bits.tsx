// PLANNER BITS
// Purpose: small pieces the planner pages share

import { Link } from "react-router"

// the machine order as a numbered list, each name links to its suggested unit
export function OrderList({ items }: { items: { kind: string; name: string; unitId: string | null }[] }) {
  return (
    <ol className="list-decimal pl-5">
      {items.map((m) => (
        <li key={m.kind}>
          {m.unitId ? (
            <Link to={`/machine/${m.unitId}`} className="text-forest underline decoration-forest/30 underline-offset-2 hover:decoration-forest">
              {m.name}
            </Link>
          ) : (
            m.name
          )}
        </li>
      ))}
    </ol>
  )
}

// the 0-100 plan score
export function ScoreBadge({ score }: { score: number }) {
  return (
    <span className="inline-flex flex-col items-center rounded-lg bg-forest px-2.5 py-1 text-cream" aria-label={`Score ${score} out of 100`}>
      <span className="font-display text-2xl leading-none">{score}</span>
      <span className="text-[10px] tracking-wide uppercase opacity-80">score</span>
    </span>
  )
}
