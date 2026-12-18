import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSETS, buildSite, ROOT, verifyOutput } from '../scripts/build.mjs'

const repository = fileURLToPath(new URL('../../', import.meta.url))
const guide = join(repository, 'docs/guide')
/** What `vite build` leaves in dist/ before the website build runs. */
const APP_FILES = [
  'app.html',
  'admin.html',
  'favicon.svg',
  'llms.txt',
  'skill.md',
  'auth.md',
  'version.json',
  'assets/app-abc123.js',
]

describe('website build', () => {
  const directories = []
  const scratch = () => {
    const directory = mkdtempSync(join(tmpdir(), 'qivo-website-build-test-'))
    directories.push(directory)
    return directory
  }
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true })
  })

  /** A dist/ directory holding the application build. */
  function appOutput(extra = []) {
    const outDir = scratch()
    for (const file of [...APP_FILES, ...extra]) {
      mkdirSync(dirname(join(outDir, file)), { recursive: true })
      writeFileSync(join(outDir, file), 'application')
    }
    return outDir
  }

  // One default build serves the tests that only read the files it returns.
  // Tests that change its input or read the files it wrote build their own.
  let defaultBuild
  const defaultSite = () => (defaultBuild ??= buildSite({ outDir: appOutput(), env: {} }))

  it('publishes the website next to the application without touching its files', () => {
    const outDir = appOutput()
    const files = buildSite({ outDir, env: { QIVO_ENVIRONMENT: 'production' } })
    const pages = JSON.parse(readFileSync(join(guide, 'pages.json'), 'utf8')).pages
    expect([...files.keys()].sort()).toEqual(
      [
        'index.html',
        'sitemap.xml',
        'docs/index.html',
        'pricing/index.html',
        'terms/index.html',
        'privacy/index.html',
        ...pages.map((page) => `docs/${page.slug}/index.html`),
        ...Object.keys(ASSETS),
        '.well-known/security.txt',
      ].sort(),
    )
    for (const file of files.keys()) expect(existsSync(join(outDir, file)), file).toBe(true)
    for (const file of APP_FILES)
      expect(readFileSync(join(outDir, file), 'utf8')).toBe('application')
    for (const file of ['index.html', 'pricing/index.html', 'docs/index.html']) {
      expect(readFileSync(join(outDir, file), 'utf8')).toContain(
        '<a href="mailto:support@qivo.io">Contact support</a>',
      )
    }
    expect(readFileSync(join(outDir, 'marketing/fonts/manrope-OFL.txt'), 'utf8')).toContain(
      'SIL OPEN FONT LICENSE',
    )
    expect(readFileSync(join(outDir, 'marketing/README.md'), 'utf8')).toContain(
      '“Austrian meadows with cows and a river” by Qivo',
    )
    const sitemap = readFileSync(join(outDir, 'sitemap.xml'), 'utf8')
    for (const path of ['/pricing/', '/terms/', '/privacy/'])
      expect(sitemap).toContain(`<loc>https://qivo.io${path}</loc>`)
  })

  it('quotes the same monthly price on the pricing page and in its description', () => {
    const pricing = JSDOM.fragment(defaultSite().get('pricing/index.html'))
    expect(pricing.querySelector('.amt')?.textContent).toBe('$1 per user/month')
    expect(pricing.querySelector('meta[name="description"]')?.content).toMatch(
      /^\$1 per user\/month, five-user minimum\./,
    )
  })

  // The homepage writes its footer by hand, apart from the generated pages.
  it('links the terms and the privacy notice from the footer of every page', () => {
    const files = defaultSite()
    const pages = [...files.keys()].filter((name) => name.endsWith('.html'))
    expect(pages).toEqual(
      expect.arrayContaining(['index.html', 'terms/index.html', 'docs/index.html']),
    )
    for (const name of pages) {
      const footer = /<footer class="site">[\s\S]*?<\/footer>/.exec(files.get(name))?.[0]
      expect(footer, name).toContain('<a href="/terms/">Terms of service</a>')
      expect(footer, name).toContain('<a href="/privacy/">Privacy notice</a>')
    }
  })

  it('refuses to replace an application file and then writes nothing', () => {
    for (const taken of ['index.html', 'robots.txt', 'pricing/index.html']) {
      const outDir = appOutput([taken])
      expect(() => buildSite({ outDir, env: {} }), taken).toThrow(
        `${taken}: would replace an application file`,
      )
      expect(existsSync(join(outDir, 'sitemap.xml')), taken).toBe(false)
      expect(readFileSync(join(outDir, taken), 'utf8')).toBe('application')
    }
  })

  // vercel.json lets browsers keep these files for a year, so a font whose
  // bytes change must never be published under a name already in use.
  it('publishes each font under a name that contains its own content hash', () => {
    const files = defaultSite()
    const fonts = [...files.keys()].filter((name) => name.endsWith('.woff2'))
    expect(
      fonts.map((name) => name.replace(/^marketing\/fonts\/|\.[0-9a-f]{8}\.woff2$/g, '')),
    ).toEqual(['manrope-normal-latin'])
    for (const name of fonts) {
      const hash = createHash('sha256').update(files.get(name)).digest('hex')
      expect(name.endsWith(`.${hash.slice(0, 8)}.woff2`), name).toBe(true)
    }
  })

  // Chrome holds the first paint only for font preloads parsed before <body>.
  it('preloads the fonts of its stylesheet at the top of every page head', () => {
    const files = defaultSite()
    const pages = [...files.keys()].filter((name) => name.endsWith('.html'))
    expect(pages).toEqual(
      expect.arrayContaining(['index.html', 'pricing/index.html', 'docs/index.html']),
    )
    for (const name of pages) {
      const html = files.get(name)
      const head = html.slice(0, html.indexOf('</head>'))
      const tags = [...head.matchAll(/<link\b[^>]*\brel="preload"[^>]*>/g)].map(([tag]) => tag)
      const preloads = tags.map(
        (tag) =>
          /^<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin \/>$/.exec(
            tag,
          )?.[1],
      )
      const faces = [...html.matchAll(/@font-face\s*\{[^}]*\burl\("([^"]+)"\)/g)]
        .map(([, url]) => url)
        .filter((url) => !url.startsWith('data:'))
      expect(faces, name).toHaveLength(1)
      expect([...preloads].sort(), name).toEqual([...faces].sort())
      const last = head.indexOf(tags.at(-1))
      expect(last, name).toBeLessThan(head.indexOf('<style'))
      expect(last, name).toBeLessThan(head.search(/<script\b|<title\b/))
    }
  })

  it('links every website and application page to the same versioned tab icon', () => {
    const files = new Map(defaultSite())
    for (const name of ['app.html', 'admin.html'])
      files.set(name, readFileSync(join(repository, name), 'utf8'))
    for (const [name, html] of files) {
      if (!name.endsWith('.html')) continue
      const icons = [...html.matchAll(/<link\b[^>]*\brel="icon"[^>]*>/g)].map(
        ([tag]) => /\bhref="([^"]*)"/.exec(tag)?.[1],
      )
      expect(icons, name).toEqual(['/favicon.svg?v=3'])
    }
  })

  // A file missing from ASSETS would leave a page with a broken image or
  // without its script, while the page itself still builds.
  it('publishes every local script, image and stylesheet resource its pages load', () => {
    const files = defaultSite()
    const loaded = new Set()
    for (const [name, body] of files) {
      if (!name.endsWith('.html')) continue
      for (const [, url] of body.matchAll(
        /<(?:script|img|link)\b[^>]*?\b(?:src|href)="(\/[^"?#]*)(?:[?#][^"]*)?"/g,
      ))
        loaded.add(url)
      for (const [, url] of body.matchAll(/url\("(\/[^"]+)"\)/g)) loaded.add(url)
    }
    expect([...loaded]).toEqual(
      expect.arrayContaining(['/marketing/nav.js', '/marketing/home.js', '/favicon.svg']),
    )
    for (const url of loaded)
      expect(files.has(url.slice(1)) || APP_FILES.includes(url.slice(1)), url).toBe(true)
  })

  it('emits the Microsoft publisher-domain association', () => {
    const outDir = appOutput()
    buildSite({ outDir, env: {} })
    expect(
      JSON.parse(
        readFileSync(join(outDir, '.well-known/microsoft-identity-association.json'), 'utf8'),
      ),
    ).toEqual({
      associatedApplications: [{ applicationId: '65decab1-4111-4a47-b321-2368c4e8262b' }],
    })
  })

  // RFC 9116: a reader ignores a file without Contact or past its Expires.
  it('publishes a security.txt with the support contact that expires 180 days after the build', () => {
    const outDir = appOutput()
    buildSite({ outDir, env: {}, now: new Date('2030-03-01T23:59:59Z') })
    expect(readFileSync(join(outDir, '.well-known/security.txt'), 'utf8')).toBe(
      'Contact: mailto:support@qivo.io\n' +
        'Expires: 2030-08-28T00:00:00.000Z\n' +
        'Preferred-Languages: en\n' +
        'Canonical: https://qivo.io/.well-known/security.txt\n',
    )
  })

  it('emits referenced guide images and fails when one is missing', () => {
    const contentDir = scratch()
    cpSync(guide, contentDir, { recursive: true })
    const page = JSON.parse(readFileSync(join(contentDir, 'pages.json'), 'utf8')).pages[0]
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    writeFileSync(join(contentDir, 'shot.png'), png)
    writeFileSync(
      join(contentDir, page.file),
      `${readFileSync(join(contentDir, page.file), 'utf8')}\n![A board](./shot.png)\n`,
    )
    const outDir = appOutput()
    buildSite({ contentDir, outDir, env: {} })
    expect(readFileSync(join(outDir, 'docs/assets/shot.png'))).toEqual(png)
    expect(readFileSync(join(outDir, `docs/${page.slug}/index.html`), 'utf8')).toContain(
      'src="/docs/assets/shot.png"',
    )
    rmSync(join(contentDir, 'shot.png'))
    expect(() => buildSite({ contentDir, outDir: appOutput(), env: {} })).toThrow(
      /Missing or invalid local image/,
    )
  })

  it.each([
    ['assets/app.js', 'export {}', /application/],
    ['docs/index.html', '<p>CONVEX_DEPLOY_KEY</p>', /credential/],
    ['notes.txt', 'preview:team:project|abcdefghijklmnopqrstuvwxyz', /credential/],
    ['index.html', '<script src="https://cdn.example/x.js"></script>', /third-party script/],
    [
      'index.html',
      '<style>@font-face{src:url(https://fonts.example/x.woff2)}</style>',
      /third-party/,
    ],
    [
      'index.html',
      '<link rel="stylesheet" href="https://cdn.example/x.css">',
      /third-party resource/,
    ],
    [
      'index.html',
      '<link rel="preload" as="font" href="//fonts.example/x.woff2">',
      /third-party resource/,
    ],
    ['docs/index.html', '<img src="https://images.example/x.png" alt="">', /third-party resource/],
    ['marketing/home.js', "import x from 'https://cdn.example/x.js'", /third-party module/],
    ['marketing/home.js', "await import('//cdn.example/x.js')", /third-party module/],
    // Spacing, quoting, later srcset entries and backslashes must not hide a request.
    ['index.html', '<script src = "https://cdn.example/x.js"></script>', /third-party script/],
    [
      'index.html',
      '<img alt="a > b" src = "https://images.example/x.png">',
      /third-party resource/,
    ],
    ['index.html', "<img src='//images.example/x.png'>", /third-party resource/],
    ['index.html', '<img src=https://images.example/x.png>', /third-party resource/],
    ['index.html', '<img src="\\\\images.example/x.png">', /third-party resource/],
    [
      'index.html',
      '<img srcset="/marketing/task.webp 1x, https://images.example/x.png 2x">',
      /third-party resource/,
    ],
    [
      'index.html',
      '<link rel="preload" as="image" imagesrcset="/a.webp 1x, //images.example/b.webp 2x">',
      /third-party resource/,
    ],
    [
      'index.html',
      '<link rel="alternate stylesheet" href="https://cdn.example/x.css">',
      /third-party resource/,
    ],
  ])('rejects output %s with unsafe content', (file, body, message) => {
    const files = defaultSite()
    // The real pages pass, including absolute canonical links and outbound <a> links.
    expect(() => verifyOutput(files)).not.toThrow()
    expect(() =>
      verifyOutput(
        new Map([
          [
            'a.html',
            '<link rel = "canonical" href = "https://qivo.io/"><a href = "https://demo.qivo.io">Demo</a>' +
              '<img srcset="/marketing/task.webp 1x, /marketing/task.webp 2x" src="data:image/png;base64,AA">',
          ],
        ]),
      ),
    ).not.toThrow()
    expect(() => verifyOutput(new Map([...files, [file, body]]))).toThrow(message)
  })

  it('lets search engines index production only', () => {
    const production = buildSite({ outDir: appOutput(), env: { QIVO_ENVIRONMENT: 'production' } })
    expect(production.get('robots.txt')).toEqual(readFileSync(join(ROOT, 'public/robots.txt')))
    expect(production.get('index.html')).not.toContain('name="robots"')
    for (const environment of [undefined, 'preview']) {
      const env = { QIVO_ENVIRONMENT: environment, SITE_ORIGIN: 'https://qivo-git-x.vercel.app' }
      const files = buildSite({ outDir: appOutput(), env })
      expect(files.get('robots.txt'), environment).toBe('User-agent: *\nDisallow: /\n')
      for (const path of ['index.html', 'pricing/index.html', 'docs/index.html'])
        expect(files.get(path), path).toContain('name="robots" content="noindex, nofollow"')
    }
  })

  it('builds each stable environment for its own origin', async () => {
    expect(() => buildSite({ outDir: appOutput(), env: { QIVO_ENVIRONMENT: 'staging' } })).toThrow(
      /SITE_ORIGIN must be https:\/\/preview\.qivo\.io/,
    )
    expect(() => buildSite({ outDir: appOutput(), env: { QIVO_ENVIRONMENT: 'preview' } })).toThrow(
      /SITE_ORIGIN must name the branch preview/,
    )
    // The theme reads SITE_ORIGIN once, when it is first imported.
    vi.resetModules()
    vi.stubEnv('SITE_ORIGIN', 'https://preview.qivo.io')
    try {
      const staging = await import('../scripts/build.mjs')
      expect(() =>
        staging.buildSite({ outDir: appOutput(), env: { QIVO_ENVIRONMENT: 'production' } }),
      ).toThrow(/SITE_ORIGIN must be https:\/\/qivo\.io/)
      const files = staging.buildSite({ outDir: appOutput(), env: { QIVO_ENVIRONMENT: 'staging' } })
      for (const path of ['index.html', 'pricing/index.html', 'docs/index.html'])
        expect(files.get(path)).toContain('rel="canonical" href="https://preview.qivo.io/')
      expect(files.get('sitemap.xml')).toContain('https://preview.qivo.io/pricing/')
      const automation = files.get('docs/automation-ai-the-rest-api-and-the-mcp-server/index.html')
      expect(automation).toContain('href="/skill.md"')
      expect(automation).not.toContain('href="https://qivo.io/skill.md"')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('skips the demo, which serves only the application', () => {
    const output = execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, VITE_APP_MODE: 'demo' },
    })
    expect(output).toContain('Skipped')
  })
})
