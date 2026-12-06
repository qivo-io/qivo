/** The website's legal pages as website/site/legal-pages.mjs publishes
 * them, at their paths and under their titles. */
export const LEGAL_PAGES = {
  terms: { path: '/terms/', title: 'Terms of service' },
  privacy: { path: '/privacy/', title: 'Privacy notice' },
} as const

export type LegalPage = keyof typeof LEGAL_PAGES

export function productionLegalPageUrl(page: LegalPage): string {
  return `https://qivo.io${LEGAL_PAGES[page].path}`
}
