/* Shared operator user actions. Convex enforces permissions; auth actions
   manage login accounts. Recovery links reach the view once via LinkReveal.
   The organization page passes promote={false}, because its role select
   already makes people org admins. The login's actions act on the row's own
   login and no other login with its address: a seat's row names its seat
   (profileId), and a login that holds no seat, which has no profileId or
   orgRole and so gets only the login's actions, names the login
   (authUserId). A recovery request starts with the page's beginLink
   (recoveryLink.ts useRecoveryLink), which shows only the newest request's
   link; its refusal goes where the row's other errors go, unless a newer
   request has started.
   An operator's own login (ownLogin) gets no Ban: Better Auth refuses a
   self-ban. */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { banLogin, promoteOrgAdmin, recoveryLink, unbanLogin } from './api'
import type { BeginRecoveryLink } from './recoveryLink'
import { StableLabel } from './ui'

export function UserActions({
  email,
  authUserId,
  profileId,
  orgRole,
  hasLogin,
  banned,
  ownLogin,
  promote = true,
  beginLink,
  onChanged,
  onError,
}: {
  email: string | null
  authUserId?: string
  profileId?: string
  orgRole?: 'admin' | 'user' | 'viewer' | 'guest'
  hasLogin: boolean
  banned: boolean
  ownLogin: boolean
  promote?: boolean
  beginLink: BeginRecoveryLink
  onChanged: () => void
  onError: (message: string) => void
}) {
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
    onError('')
    fn()
      .catch((e: Error) => onError(e.message))
      .finally(() => {
        setBusy('')
        releaseUpdateBlock()
      })
  }

  return (
    <span className="inline-flex flex-wrap justify-end gap-2">
      {/* Guests cannot be promoted here. Viewers remain eligible for lockout
          rescue; the server refuses agents. */}
      {promote && profileId !== undefined && (orgRole === 'user' || orgRole === 'viewer') && (
        <Button
          type="button"
          size="sm"
          className="px-2"
          disabled={busy !== ''}
          onClick={() =>
            run('promote', async () => {
              await promoteOrgAdmin(profileId)
              onChanged()
            })
          }
        >
          <StableLabel
            labels={['Make org admin', '…']}
            current={busy === 'promote' ? '…' : 'Make org admin'}
          />
        </Button>
      )}
      {email && hasLogin && (
        <Button
          type="button"
          size="sm"
          className="px-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
          disabled={busy !== '' && busy !== 'link'}
          aria-disabled={busy === 'link' || undefined}
          title="One-time password reset link"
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
            labels={['Recovery link', '…']}
            current={busy === 'link' ? '…' : 'Recovery link'}
          />
        </Button>
      )}
      {email && hasLogin && !ownLogin && (
        <Button
          type="button"
          size="sm"
          variant="default"
          className={banned ? 'px-2' : 'px-2 text-danger'}
          disabled={busy !== ''}
          title={banned ? 'Lift the sign-in ban' : 'Block this account from signing in'}
          onClick={() =>
            run('ban', async () => {
              await (banned ? unbanLogin : banLogin)({ email, ...row })
              onChanged()
            })
          }
        >
          <StableLabel
            labels={[banned ? 'Unban' : 'Ban', '…']}
            current={busy === 'ban' ? '…' : banned ? 'Unban' : 'Ban'}
          />
        </Button>
      )}
    </span>
  )
}
