# Website

`website/` builds the qivo.io homepage, pricing page, the rendered user guide
at `/docs/`, the terms of service at `/terms/`, the privacy notice at
`/privacy/`, the sitemap and `robots.txt`. It has no bundler.
`scripts/build.mjs` renders `docs/guide/` and `legal/` with the code in `site/`
and writes the pages into `dist/` after `vite build`. One deployment then
serves the website, `/app` and `/admin`.

| Path | Contents |
| --- | --- |
| `index.html` | The homepage, written by hand |
| `legal/terms.md`, `legal/privacy.md` | The text of the terms of service, with the data processing agreement, and of the privacy notice |
| `site/pages.mjs` | The docs pages, the pricing page, the legal pages and the sitemap |
| `site/docs.mjs`, `site/md.mjs` | Guide loading, validation and Markdown rendering |
| `site/legal.mjs` | The legal pages' titles and descriptions, and their link checks |
| `site/theme.mjs` | The shared stylesheet, header, footer and fonts |
| `site/home.mjs` | The homepage screenshot lightbox, published as `/marketing/home.js` |
| `site/nav.mjs` | The line under the sticky header once a page scrolls, and the docs sidebar opening at the current page, published as `/marketing/nav.js` |
| `public/` | Images, the Manrope font, `robots.txt` and the Microsoft publisher-domain file |

## Work on it

```sh
npm run build
npm run preview
```

Then open the address `vite preview` prints. `/` shows the homepage, and
`/app` and `/admin` work as in production. `npm run dev` has no website and
sends `/` to the app. The tests run with the rest of the suite:
`npx vitest run website`.

## Rules the build enforces

- **Only named files.** `ASSETS` in `scripts/build.mjs` lists every file
  copied from `public/`. Add new files there.
- **No application files.** The build fails rather than replace a file that
  `vite build` wrote, and never writes under `/assets/`, where the application
  keeps its year-long cached bundles.
- **No third-party requests.** Pages may not load scripts, modules,
  stylesheets, fonts, images or frames from another origin, and the build
  rejects text that looks like a credential. Plain links may point anywhere.
  The website runs on the same origin as the signed-in app.
- **Indexing.** Only production (`QIVO_ENVIRONMENT=production`) may be
  indexed. Every other build marks pages `noindex` and disallows crawling.
- **Origin.** Canonical links and the sitemap use `SITE_ORIGIN`. Production
  must be built for `https://qivo.io` and staging for
  `https://preview.qivo.io`.
- **The demo leaves it out.** demo.qivo.io serves only the application, so
  the build skips itself when `VITE_APP_MODE=demo`, and the demo build fails
  if it finds website files.

## Fonts

The "Qivo" wordmark uses the same Rubik subset as the application
(`src/assets/fonts/rubik-700-qivo.woff2`), embedded in the stylesheet so it
never waits for a request. Manrope sets the text. It is published under a name
that contains a hash of its contents and preloaded at the top of every page.
`vercel.json` lets browsers keep that file for a year, so changed font bytes
must get a new name, and the build derives it from the content. Font sources
and licenses are listed in `public/marketing/README.md`.

## Legal pages

`legal/terms.md` and `legal/privacy.md` are rendered as they are written, with
the same Markdown renderer as the guide. Edit them to change the published
wording. The page title comes from `site/legal.mjs`, so a text has no
top-level `#` heading. Each text starts with its own date line. Link to another
page of the website with a site-relative path, such as `/privacy/` or
`/docs/organization-and-team-settings/#export-data`, so the link stays on the
deployment that serves the page. The build fails when such a link is absolute
or names a page or section that does not exist among the legal and guide pages.
On a phone, a table shows each row as a list, with each value under its
column's name.

## Docs

The guide is written in `docs/guide/`. See
[publishing documentation](../docs/documentation.md) for its rules.
`test/fixtures/docs-compatibility.json` lists published page URLs and
anchors. Never remove or rename a published page slug. To rename a published
subsection heading, keep its old anchor in that page's `aliases` in
`docs/guide/pages.json`.
