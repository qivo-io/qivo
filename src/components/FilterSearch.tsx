import { type ComponentProps, type RefObject, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { LIMITS } from '../../convex/lib/limits'
import { useText } from '../i18n/text'
import { type Ground, groundRadius } from './ground'
import { LimitedInput } from './LimitedField'
import { Icon } from './qivo/icon'

type FilterSearchProps = Omit<
  ComponentProps<'input'>,
  'value' | 'onChange' | 'width' | 'ref' | 'maxLength'
> & {
  value: string
  onValue: (value: string) => void
  ref?: RefObject<HTMLInputElement | null>
  width?: number
  ground?: Ground
  limited?: boolean
  wrapperData?: Record<`data-${string}`, string>
}

export function ClearSearch({
  field,
  onValue,
}: {
  field: RefObject<HTMLInputElement | null>
  onValue: (value: string) => void
}) {
  const t = useText('projects')
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-6 w-6 shrink-0 [[data-phone]_&]:size-control"
      title={t('clearSearch')}
      aria-label={t('clearSearch')}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.stopPropagation()
      }}
      onClick={() => {
        field.current?.focus()
        onValue('')
      }}
    >
      <Icon name="close" size={12} />
    </Button>
  )
}

export function FilterSearch({
  value,
  onValue,
  width,
  ground = 'page',
  className,
  limited,
  wrapperData,
  ref,
  ...input
}: FilterSearchProps) {
  const local = useRef<HTMLInputElement>(null)
  const field = ref ?? local
  const props = {
    'aria-label': input.placeholder,
    ...input,
    ref: field,
    value,
    onChange: (event) => onValue(event.target.value),
    className:
      'h-full min-w-0 flex-1 rounded-none border-none bg-transparent p-0 font-sans text-base text-text-1 shadow-none',
  } satisfies ComponentProps<typeof Input>
  return (
    <div
      {...wrapperData}
      data-filter-search
      style={width === undefined ? undefined : { flex: `0 1 ${width}px` }}
      className={cn(
        'flex h-control min-w-24 items-center gap-2 border border-border px-2 text-text-3 transition-[border-color,color] row-hover:border-border-strong row-hover:text-text-2 focus-within:text-text-2',
        ground === 'well' ? 'bg-transparent' : 'bg-surface-1',
        groundRadius(ground),
        className,
      )}
    >
      <Icon name="search" size={16} />
      {limited ? (
        <LimitedInput
          {...props}
          limit={LIMITS.search}
          wrapperClassName="h-full flex-1"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && value) {
              event.stopPropagation()
              onValue('')
            } else input.onKeyDown?.(event)
          }}
        />
      ) : (
        <Input {...props} />
      )}
      {value && <ClearSearch field={field} onValue={onValue} />}
    </div>
  )
}
