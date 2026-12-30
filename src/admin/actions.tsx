/* Shared operator user actions. Convex enforces permissions; auth actions
   manage login accounts. Recovery links reach the view once via LinkReveal.
   Login actions target the row's own login even if another login shares
   its address. A seat names its profile (profileId). A login without a
   seat names the login (authUserId). A recovery request starts with the page's beginLink
   (recoveryLink.ts useRecoveryLink), which shows only the newest request's
   link; its refusal goes where the row's other errors go, unless a newer
   request has started.
   An operator's own login (ownLogin) gets no Ban: Better Auth refuses a
   self-ban. */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { useText } from '../i18n/text'
import { banLogin, promoteOrgAdmin, recoveryLink, type SeatRow, unbanLogin } from './api'
import type { BeginRecoveryLink } from './recoveryLink'
import { StableLabel } from './ui'

export function UserActions({
  email,
  authUserId,
  profileId,
  promotion,
  hasLogin,
  banned,
  ownLogin,
  beginLink,
  onChanged,
  onError,
}: {
  email: string | null
  authUserId?: string
  profileId?: string
  promotion?: SeatRow | null
  hasLogin: boolean
  banned: boolean
  ownLogin: boolean
  beginLink: BeginRecoveryLink
  onChanged: () => void
  onError: (error: Error | null) => void
}) {
  const t = useText('adminShell')
  const banLabel = t(banned ? 'unban' : 'ban')
  const [busy, setBusy] = useState('')
  useUpdateBlocker(!!busy)

  const row =
    authUserId !== undefined
      ? { auth_user_id: authUserId }
      : profileId !== undefined
        ? { profile_id: profileId }
        : {}

  const run = (label: string, fn: () => Promise<void>) => {
    const releaseUpdateBlock = beginUpdateBlock()
    setBusy(label)
    onError(null)
    fn()
      .catch(onError)
      .finally(() => {
        setBusy('')
        releaseUpdateBlock()
      })
  }

  return (
    <span className="inline-flex flex-wrap justify-end gap-2">
      {/* Guests cannot be promoted here. Viewers remain eligible for lockout
          rescue; the server refuses agents. */}
      {promotion && (promotion.org_role === 'user' || promotion.org_role === 'viewer') && (
        <Button
          type="button"
          size="sm"
          className="px-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
          disabled={busy !== '' && busy !== 'promote'}
          aria-disabled={busy === 'promote' || undefined}
          onClick={() => {
            if (busy) return
            run('promote', async () => {
              await promoteOrgAdmin(promotion)
              onChanged()
            })
          }}
        >
          <StableLabel
            labels={[t('makeOrgAdmin'), '…']}
            current={busy === 'promote' ? '…' : t('makeOrgAdmin')}
          />
        </Button>
      )}
      {email && hasLogin && (
        <Button
          data-user-command="recovery"
          type="button"
          size="sm"
          className="px-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
          disabled={busy !== '' && busy !== 'link'}
          aria-disabled={busy === 'link' || undefined}
          title={t('resetLinkTitle')}
          onClick={(event) => {
            if (busy) return
            const request = beginLink(event.currentTarget)
            run('link', async () => {
              try {
                request.show(await recoveryLink({ email, ...row }))
              } catch (e) {
                if (request.isNewest()) throw e
              }
            })
          }}
        >
          <StableLabel
            labels={[t('recoveryLink'), '…']}
            current={busy === 'link' ? '…' : t('recoveryLink')}
          />
        </Button>
      )}
      {email && hasLogin && !ownLogin && (
        <Button
          data-user-command={banned ? 'unban' : 'ban'}
          type="button"
          size="sm"
          variant="default"
          className={banned ? 'px-2' : 'px-2 text-danger'}
          disabled={busy !== ''}
          title={t(banned ? 'liftBan' : 'blockSignIn')}
          onClick={() =>
            run('ban', async () => {
              await (banned ? unbanLogin : banLogin)({ email, ...row })
              onChanged()
            })
          }
        >
          <StableLabel labels={[banLabel, '…']} current={busy === 'ban' ? '…' : banLabel} />
        </Button>
      )}
    </span>
  )
}
