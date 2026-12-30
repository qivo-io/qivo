# Website

`website/` builds the qivo.io homepage, pricing page, the rendered user guide
at `/docs/`, the terms of service at `/terms/`, the privacy notice at
`/privacy/`, the sitemap, `robots.txt` and `/.well-known/security.txt`. It
has no bundler.
`scripts/build.mjs` renders `docs/guide/` and `legal/` with the code in `site/`
and writes the pages into `dist/` after `vite build`. One deployment then
serves the website, `/app` and `/admin`. `security.txt` gives
`support@qivo.io` as the contact for security reports, as RFC 9116
describes, and expires 180 days after the build, so each release renews it.

| Path | Contents |
| --- | --- |
| `index.html` | The homepage, written by hand |
| `legal/terms.md`, `legal/privacy.md` | The text of the terms of service, with the data processing agreement, and of the privacy notice |
| `site/pages.mjs` | The docs pages, the pricing page, the legal pages and the sitemap |
| `site/docs.mjs`, `site/md.mjs` | Guide loading, validation and Markdown rendering |
| `site/legal-pages.mjs`, `site/legal.mjs` | The legal pages' paths, titles and descriptions, and their rendering and link checks |
| `site/theme.mjs` | The shared stylesheet, header, footer and fonts |
| `site/home.mjs` | The homepage screenshot lightbox, published as `/marketing/home.js` |
| `site/nav.mjs` | Sign-in and signup links, the line under the sticky header on scroll and the docs sidebar opening at the current page, published as `/marketing/nav.js` |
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

## Sign-in, signup and demo links

The navigation script reads the page language from `<html lang>`. English
is the app's default, so English pages keep `/app` and `/app#signup`.
On a page with `lang="de"`, those links on the same origin become
`/app?lang=de` and `/app?lang=de#signup`. The demo link opens
`https://demo.qivo.io/app?lang=de`. The app uses this hint when
there is no saved language.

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
  `https://preview.qivo.io`. `security.txt` names
  `https://qivo.io/.well-known/security.txt` as its canonical address in
  every build.
- **The demo leaves it out.** demo.qivo.io serves only the application, so
  the build skips itself when `VITE_APP_MODE=demo`, and the demo build fails
  if it finds website files.

## Wordmark and font

The shared stylesheet embeds the application's `public/qivo-wordmark-white.svg`
as a mask, so the logo needs no extra request. The header and footer use
the navy text color (`--text-1`) for the wordmark. In forced-colors mode,
the wordmark uses the system link color (`LinkText`).

Manrope sets the text. The build gives the font a name that contains a hash
of its contents and preloads it at the top of every page. `vercel.json` lets
browsers keep the file for a year, so changed font bytes must get a new name.
`public/marketing/README.md` lists the font source and license.

## Legal pages

`legal/terms.md` and `legal/privacy.md` are rendered as they are written, with
the same Markdown renderer as the guide. Edit them to change the published
wording. The page title comes from `site/legal-pages.mjs`, so a text has no
top-level `#` heading. Each text starts with its own date line. Link to another
page of the website with a site-relative path, such as `/privacy/` or
`/docs/organization-and-team-settings/#export-data`, so the link stays on the
deployment that serves the page. The build fails when a link to the website is
absolute, also with `http://` or the staging host, or names a page that does
not exist. It checks an anchor on the homepage, a legal page or a guide page,
and accepts none on the pricing page. A guide page may link to a legal page
and its sections in the same way. On a phone, a table shows each row as a
list: the first cell as the row's name, and each other value under its
column's name.

## Docs

The guide is written in `docs/guide/`. See
[publishing documentation](../docs/documentation.md) for its rules.
`test/fixtures/docs-compatibility.json` lists published page URLs and
anchors. Never remove or rename a published page slug. To rename a published
subsection heading, keep its old anchor in that page's `aliases` in
`docs/guide/pages.json`.
