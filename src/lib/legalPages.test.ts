import { describe, expect, it } from 'vitest'
import { legalPageHref } from './legalPages'

const website = { demo: false, dev: false, desktop: false }

describe('the address of a legal page', () => {
  it('stays on a host that serves the website, so staging links to its own pages', () => {
    expect(legalPageHref('terms', website)).toBe('/terms/')
    expect(legalPageHref('privacy', website)).toBe('/privacy/')
  })

  it.each([
    ['the demo', { demo: true }],
    ['the dev server', { dev: true }],
    ['the desktop app', { desktop: true }],
  ])('is the production website’s in %s', (_, host) => {
    expect(legalPageHref('terms', { ...website, ...host })).toBe('https://qivo.io/terms/')
    expect(legalPageHref('privacy', { ...website, ...host })).toBe('https://qivo.io/privacy/')
  })
})
