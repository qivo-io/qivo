import { LEGAL_PAGES, type LegalPage } from '../../convex/lib/legalPages'
import { websitePageHref } from '../lib/websitePages'

const LINK_CLASS = 'whitespace-nowrap underline underline-offset-2 hover:text-text-1'

// A new tab, or the system browser in the desktop app, keeps a form that is
// being filled in.
export function LegalLink({ page }: { page: LegalPage }) {
  return (
    <a
      href={websitePageHref(LEGAL_PAGES[page].path)}
      target="_blank"
      rel="noopener noreferrer"
      className={LINK_CLASS}
    >
      {LEGAL_PAGES[page].title}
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
