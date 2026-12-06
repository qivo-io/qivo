import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decode } from './docs.mjs'
import { LEGAL_DIR, LEGAL_PAGES } from './legal-pages.mjs'
import { render } from './md.mjs'
import { ORIGIN } from './theme.mjs'

const HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'index.html')

/** The hosts this website is served on. A link to one of them, with http or
 * https, is a link to this website. */
const LOCAL_HOSTS = new Set([new URL(ORIGIN).hostname, 'qivo.io', 'www.qivo.io', 'preview.qivo.io'])

const isApp = (path) => path === '/app' || path.startsWith('/app/') || path === '/admin'

/** The legal pages, rendered from `legalDir`. A link to this website must be
 * site-relative, such as `/privacy/`, so it stays on the deployment that
 * serves the page. It must name the homepage, the pricing page, the app, a
 * legal page or a page of `guide`, the result of loadDocs, and an anchor on
 * the homepage, a legal page or a guide page must exist there. Throws with
 * every problem listed when one does not. */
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
  targets.set('/pricing/', new Set())
  const homeIds = () =>
    new Set([...readFileSync(HOME, 'utf8').matchAll(/\bid=["']([^"']+)["']/g)].map(([, id]) => id))
  for (const page of pages) {
    for (const href of page.links) {
      const issue = (message) => errors.push(`legal/${page.file}: ${message} "${href}"`)
      const url = new URL(href, `${ORIGIN}${page.path}`)
      if (!/^https?:$/.test(url.protocol) || !LOCAL_HOSTS.has(url.hostname)) continue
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
      if (isApp(path)) continue
      const home = path === '/' || path === '/index.html'
      const ids = home ? homeIds() : targets.get(`${path.replace(/\/(?:index\.html)?$/, '')}/`)
      if (!ids) issue('Broken internal link')
      else if (id && !ids.has(id)) issue('Broken internal anchor')
    }
  }
  if (errors.length)
    throw new Error(`Legal page errors:\n${errors.map((e) => `  ${e}`).join('\n')}`)
  return pages
}
