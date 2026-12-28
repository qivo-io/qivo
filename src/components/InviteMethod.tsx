import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { cn } from '@/lib/utils'
import type { SignInMethod } from '../../convex/lib/signInPolicy'

export function InviteMethod({
  id,
  label,
  value,
  locked,
  disabled,
  onChange,
  className,
}: {
  id: string
  label?: string
  value: SignInMethod
  locked?: string
  disabled?: boolean
  onChange: (method: SignInMethod) => void
  className?: string
}) {
  return (
    <span className={cn('relative flex h-control w-full min-w-0 items-center', className)}>
      <NativeSelect
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled || !!locked}
        title={locked}
        onChange={(event) => {
          const method = event.target.value
          if (method === 'any' || method === 'microsoft' || method === 'google') onChange(method)
        }}
        className={cn(
          'h-full w-full bg-surface-1 text-sm',
          locked && 'bg-none! disabled:opacity-100 [&::picker-icon]:invisible',
        )}
      >
        <option value="any">Any method</option>
        <optgroup label="Work or school accounts">
          <option value="microsoft">Microsoft</option>
          <option value="google">Google</option>
        </optgroup>
      </NativeSelect>
      {locked && (
        <Lock
          aria-hidden="true"
          className="pointer-events-none absolute right-2 size-3.5 text-text-2"
        />
      )}
    </span>
  )
}

export function InviteMethodError({ retry }: { retry?: () => void }) {
  return retry ? (
    <p role="alert" className="flex items-center gap-2 text-sm text-danger">
      Couldn’t check sign-in methods.
      <Button type="button" size="sm" onClick={retry}>
        Retry
      </Button>
    </p>
  ) : null
}
