import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decode } from './docs.mjs'
import { render } from './md.mjs'
import { ORIGIN } from './theme.mjs'

const LEGAL_DIR = fileURLToPath(new URL('../legal/', import.meta.url))

const LEGAL_PAGES = [
  {
    file: 'terms.md',
    path: '/terms/',
    title: 'Terms of service',
    description: 'The terms of service for Qivo, including the data processing agreement.',
  },
  {
    file: 'privacy.md',
    path: '/privacy/',
    title: 'Privacy notice',
    description: 'How Qivo collects and uses personal data, and the rights you have.',
  },
]

const LOCAL_ORIGINS = new Set([new URL(ORIGIN).origin, 'https://qivo.io', 'https://www.qivo.io'])

/** The legal pages, rendered from `legalDir`. A link to this website must be
 * site-relative, such as `/privacy/`, so it stays on the deployment that
 * serves the page, and must name a legal page or a page of `guide`, the
 * result of loadDocs, with an anchor that exists there. Throws with every
 * problem listed when one does not. */
export function loadLegal({ guide, legalDir = LEGAL_DIR }) {
  const errors = []
  const pages = LEGAL_PAGES.map((entry) => {
    const page = { ...entry, ids: new Set(), links: [] }
    const issue = (message) => errors.push(`legal/${entry.file}: ${message}`)
    try {
      page.html = render(readFileSync(join(legalDir, entry.file), 'utf8'), {
        onHeading: ({ level, id }) => {
          if (level === 1)
            issue(`Remove the top-level heading "${id}", site/legal.mjs sets the title`)
          page.ids.add(id)
        },
        resolveLink: (href) => {
          page.links.push(href)
          return href
        },
      })
    } catch (error) {
      issue(error.message)
    }
    return page
  })

  const targets = new Map([...pages, guide.overview, ...guide.pages].map((p) => [p.path, p.ids]))
  for (const page of pages) {
    for (const href of page.links) {
      const issue = (message) => errors.push(`legal/${page.file}: ${message} "${href}"`)
      const url = new URL(href, `${ORIGIN}${page.path}`)
      if (!LOCAL_ORIGINS.has(url.origin)) continue
      if (!/^[/#]/.test(href) || href.startsWith('//')) {
        issue('Use a site-relative link')
        continue
      }
      const path = decode(url.pathname)
      const id = decode(url.hash.slice(1))
      if (path === null || id === null) {
        issue('Invalid link encoding')
        continue
      }
      const ids = targets.get(`${path.replace(/\/(?:index\.html)?$/, '')}/`)
      if (!ids) issue('Broken internal link')
      else if (id && !ids.has(id)) issue('Broken internal anchor')
    }
  }
  if (errors.length)
    throw new Error(`Legal page errors:\n${errors.map((e) => `  ${e}`).join('\n')}`)
  return pages
}
