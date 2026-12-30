/* The role field shared by the invitation dialogs and the organization's
   People table. Labels and order match the in-app Add a person form
   (src/panels/settings/UsersSettings.tsx). */
import { Lock } from 'lucide-react'
import { NativeSelect } from '@/components/ui/native-select'
import { HoverTooltip } from '@/components/ui/tooltip'
import { useText } from '@/i18n/text'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { cn } from '@/lib/utils'
import type { InviteRole } from '../api'

const ROLE_ORDER: InviteRole[] = ['user', 'viewer', 'admin']

/* `agent` leaves Org admin out, because an agent cannot be one. */
export function RoleSelect({
  value,
  onChange,
  agent = false,
  disabled,
  className,
  'aria-label': ariaLabel,
}: {
  value: InviteRole
  onChange: (role: InviteRole) => void
  agent?: boolean
  disabled?: boolean
  className?: string
  'aria-label'?: string
}) {
  const t = useText('adminOrgs')
  return (
    <NativeSelect
      aria-label={ariaLabel ?? t('role')}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        const role = ROLE_ORDER.find((r) => r === event.target.value)
        if (role) onChange(role)
      }}
      className={cn('w-full bg-surface-1 text-sm', className)}
    >
      {ROLE_ORDER.filter((role) => !agent || role !== 'admin').map((role) => (
        <option key={role} value={role}>
          {ORG_ROLE_LABELS[role]}
        </option>
      ))}
    </NativeSelect>
  )
}

/* The role field when only Org admin is allowed. It has the face of a select,
   with a lock where the chevron would be. */
export function LockedRole({ title, className }: { title?: string; className?: string }) {
  const t = useText('adminOrgs')
  return (
    <HoverTooltip content={title}>
      <div
        data-locked-role=""
        className={cn(
          'flex min-h-control w-full items-center justify-between gap-2 rounded-md border border-input px-2.5 text-sm whitespace-normal text-text-1 wrap-anywhere',
          className,
        )}
      >
        <span>
          {ORG_ROLE_LABELS.admin}
          <span className="sr-only">{t('locked')}</span>
        </span>
        <Lock className="size-3.5 shrink-0 text-text-2" aria-hidden="true" />
      </div>
    </HoverTooltip>
  )
}
