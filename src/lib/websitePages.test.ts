import { describe, expect, it } from 'vitest'
import { DOCS_PAGE } from '../../convex/lib/legalPages'
import { websitePageHref } from './websitePages'

const website = { demo: false, dev: false, desktop: false }

describe('the address of a website page', () => {
  it('stays on a host that serves the website, so staging links to its own pages', () => {
    expect(websitePageHref(DOCS_PAGE.path, website)).toBe('/docs/')
  })

  it.each([
    ['the demo', { demo: true }],
    ['the dev server', { dev: true }],
    ['the desktop app', { desktop: true }],
  ])('is the production website’s in %s', (_, host) => {
    expect(websitePageHref(DOCS_PAGE.path, { ...website, ...host })).toBe('https://qivo.io/docs/')
  })
})
