/** The website's legal pages as website/site/legal-pages.mjs publishes
 * them, at their paths and under their titles. */
export const LEGAL_PAGES = {
  terms: { path: '/terms/', title: 'Terms of service' },
  privacy: { path: '/privacy/', title: 'Privacy notice' },
} as const

export type LegalPage = keyof typeof LEGAL_PAGES

/** The website's documentation, as website/site/docs.mjs publishes its
 * overview. */
export const DOCS_PAGE = { path: '/docs/', title: 'Documentation' } as const

export function productionWebsiteUrl(path: string): string {
  return `https://qivo.io${path}`
}
