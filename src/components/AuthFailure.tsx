import { useTranslation } from 'react-i18next'

const fallback = {
  signUp: 'errors.signUp',
  signIn: 'errors.signIn',
  reset: 'errors.resetSend',
  resend: 'errors.verificationSend',
  updatePassword: 'errors.resetSave',
  admin: 'admin.failed',
} as const

export type AuthFailure = {
  action: keyof typeof fallback
  code?: string
  message?: string
}

export function AuthFailure({ action, code, message }: AuthFailure) {
  const { t } = useTranslation('auth')
  switch (code) {
    case 'INVALID_EMAIL':
      return t('errors.invalidEmail')
    case 'INVALID_EMAIL_OR_PASSWORD':
    case 'INVALID_PASSWORD':
    case 'USER_NOT_FOUND':
      return t('errors.credentials')
    case 'PASSWORD_TOO_SHORT':
      return t('errors.passwordShort')
    case 'PASSWORD_TOO_LONG':
      return t('errors.passwordLong')
    case 'BANNED_USER':
      return t('errors.banned')
    case 'UNMAILABLE_EMAIL':
      return t('mail.invalidAddress')
    case 'SESSION_REQUIRED':
      if (action === 'resend') return t('mail.sessionRequired')
      break
    case 'AUTH_MAIL_UNAVAILABLE':
    case 'AUTH_MAIL_NOT_SENT': {
      if (action === 'updatePassword') break
      const flow = action === 'admin' ? 'signIn' : action
      if (code === 'AUTH_MAIL_UNAVAILABLE') return t(`mail.${flow}Unavailable`)
      for (const outcome of ['Unsent', 'Uncertain'] as const) {
        const key = `mail.${flow}${outcome}` as const
        if (message === t(key, { lng: 'en' })) return t(key)
      }
      break
    }
  }
  return message || t(fallback[action])
}
