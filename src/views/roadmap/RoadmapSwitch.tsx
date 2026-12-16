import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function RoadmapSwitch({
  checked,
  children,
  className,
  ...props
}: ComponentProps<typeof Button> & { checked: boolean }) {
  return (
    <Button
      {...props}
      type="button"
      variant="ghost"
      role="switch"
      aria-checked={checked}
      className={cn(
        'group justify-start disabled:cursor-default! aria-disabled:cursor-default!',
        className,
      )}
    >
      {children}
      <span
        aria-hidden
        className="ml-auto flex h-5 w-8.5 shrink-0 items-center rounded-pill bg-[var(--switch-off)] p-0.5 transition-colors group-aria-checked:bg-primary group-disabled:opacity-50 forced-colors:outline"
      >
        <span className="size-4 rounded-full bg-white shadow-card transition-transform group-aria-checked:translate-x-3.5 forced-colors:outline" />
      </span>
    </Button>
  )
}
