// PLANNER BITS
// Purpose: small pieces the planner pages share

// the 0-100 plan score
export function ScoreBadge({ score }: { score: number }) {
  return (
    <span className="inline-flex flex-col items-center rounded-lg bg-forest px-2.5 py-1 text-cream" aria-label={`Score ${score} out of 100`}>
      <span className="font-display text-2xl leading-none">{score}</span>
      <span className="text-[10px] tracking-wide uppercase opacity-80">score</span>
    </span>
  )
}
