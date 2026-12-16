import { MenuLabel } from './MenuLabel'

export function RoadmapActionLabel({ children, count }: { children: string; count: number }) {
  return (
    <span className="flex items-center gap-1">
      <MenuLabel>{children}</MenuLabel>
      <span className="grid h-5 w-6 place-items-center rounded-sm bg-surface-3 font-mono text-xs font-medium text-text-1 empty:invisible">
        {count > 0 && (count > 9 ? '9+' : count)}
      </span>
    </span>
  )
}
