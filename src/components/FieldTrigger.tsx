import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownChevron } from '@/components/ui/select'
import { cn } from '@/lib/utils'

export function FieldTrigger({
  children,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'asChild' | 'type' | 'variant'>) {
  return (
    <Button
      {...props}
      type="button"
      data-field-trigger
      className={cn(
        'justify-between bg-surface-1 pr-2 pl-2.5 text-base font-normal has-[>svg]:pr-2',
        className,
      )}
    >
      {children}
      <DropdownChevron />
    </Button>
  )
}
