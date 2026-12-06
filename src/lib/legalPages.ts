import { LEGAL_PAGES, type LegalPage, productionLegalPageUrl } from '../../convex/lib/legalPages'
import { DEMO_MODE } from './demoMode'

type Host = {
  /** the demo build, which leaves the website out */
  demo: boolean
  /** Vite's dev server, which has no website */
  dev: boolean
  /** the desktop app, whose shell opens the page in the system browser */
  desktop: boolean
}

/** The address of a legal page for the app on `host`: the page of the
 * app's own host where that host serves the website, so that staging links
 * to staging's pages, and production's page everywhere else. */
export function legalPageHref(
  page: LegalPage,
  host: Host = { demo: DEMO_MODE, dev: import.meta.env.DEV, desktop: !!window.qivoDesktop },
): string {
  return host.demo || host.dev || host.desktop
    ? productionLegalPageUrl(page)
    : LEGAL_PAGES[page].path
}
