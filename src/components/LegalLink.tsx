import { LEGAL_PAGES, type LegalPage } from '../../convex/lib/legalPages'
import { useText } from '../i18n/text'
import { websitePageHref } from '../lib/websitePages'

// A new tab, or the system browser in the desktop app, keeps a form that is
// being filled in.
export function LegalLink({ page }: { page: LegalPage }) {
  const t = useText('common')
  return (
    <a
      href={websitePageHref(LEGAL_PAGES[page].path)}
      target="_blank"
      rel="noopener noreferrer"
      className="wrap-anywhere whitespace-normal underline underline-offset-2 hover:text-text-1"
    >
      {t(`legal.${page}`)}
    </a>
  )
}

export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <div
      data-legal-links
      className={`flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-2 ${className}`}
    >
      <LegalLink page="terms" />
      <LegalLink page="privacy" />
    </div>
  )
}
