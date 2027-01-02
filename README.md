# Qivo

Work orchestration and capacity-aware planning for people and AI agents.
Qivo includes boards, roadmaps, team sync, tasks, comments, file attachments,
organization/project access controls, and REST and MCP interfaces.

- Hosted application: https://qivo.io/app
- Public demo: https://demo.qivo.io
- User documentation: https://qivo.io/docs/
- Source: https://github.com/qivo-io/qivo

Browse the [project documentation](docs-agents/README.md) by topic or see
the [source material](docs/README.md) for legal texts, licenses and credits.

## Architecture

Vite, React and TypeScript provide the planner and Qivo Admin.
Tailwind and locally owned shadcn components share the application design system.
Convex hosts the database, functions and storage; Better Auth provides sign-in
and browser-approved MCP connections. Polar supports optional billing.

`src/` contains the frontend, `convex/` the backend and hermetic backend tests,
`website/` the qivo.io homepage, pricing page, terms of service, privacy notice
and docs renderer, `desktop/` the Electron shell, and `scripts/` build and
verification tools. User-facing guides are Markdown in
[docs/guide/](docs/guide/) ([publishing rules](docs/documentation.md)); machine
contracts are in [docs/rest-api.md](docs/rest-api.md) and [docs/mcp.md](docs/mcp.md).
The agent guides `llms.txt`, `skill.md` and `auth.md` are in `public/`.

A deployment serves the website at `/`, `/docs/`, `/pricing/`, `/terms/` and
`/privacy/`, the planner at `/app` and Qivo Admin at `/admin`. See
[website/README.md](website/README.md).

## Development

Use Node.js 24.22.1 or a later 24.x release (`engines` in `package.json`) and
the checked-in npm lockfiles:

```sh
npm ci
npm run desktop:install
cp .env.example .env.local
```

Desktop builds are paused. The desktop type checks and unit tests still
require `npm run desktop:install`. Only the Electron packaging and downloader
tests are paused.

Fill the two `VITE_CONVEX_*` placeholders with your own development backend
URLs. External contributors should provision their own Convex development
project and configure its sign-in/runtime environment; do not use Qivo's hosted
production backend as a test environment. Never commit `.env` or real credentials.
Authorized maintainers follow private instructions, `AGENTS-public-repo.md` in
`qivo-io/qivo-internal`. A `post-checkout` Git hook from their agent tooling
copies that file into each maintainer checkout as an ignored, read-only
`AGENTS.md`. It covers setup, the shared command-level credential helper and
the rules for deployments and production. If a maintainer checkout has no
`AGENTS.md`, as after the pull that stopped tracking it, switch to the branch
again, such as `git switch main`, which runs the hook, or read
`git show origin/main:AGENTS-public-repo.md` in the qivo-internal checkout. Run
no authenticated, deployment, seed, reset or production command before that.

Set backend `QIVO_ENVIRONMENT=development` explicitly. Fixture provisioning
requires private generated credentials and an absolute
`QIVO_FIXTURE_CREDENTIALS_DIR` outside the public checkout. Only a disposable
local backend (`--local`) may keep them in a private directory under the
checkout's git-ignored `dev-temp/`.
Deployments never provision shared accounts or reset data automatically.
They keep data, except that Convex deletes a branch preview's backend 3 days
after the branch's last push.

Use `temp/` at the repository root for disposable work. Existing tools use
`dev-temp/`. Git and the test runner ignore both directories, and the
development server neither serves nor watches their contents.

After configuring your development backend, `npm run dev` runs Convex and Vite
on port 5199. `/` redirects to the planner at `/app`, and Qivo Admin
is `/admin`. Configure the backend `SITE_URL` to the exact development origin.
To see the website, run `npm run build` and then `npm run preview`.

The task description editor uses `prosemirror-view` through `@tiptap/pm`.
Tiptap 3.35.4 is built against 1.42.6. Its range allows newer releases,
but the root package pins 1.42.9 to keep native mouse selection.
Since 1.43.0 the library handles mouse selection itself, with changes to
drag selection and scrolling through 1.46.0. Remove the override once
Tiptap builds against 1.44 or later, or once selection fixes settle.
Check dragging across text and Ctrl or Cmd clicking a link in the editor.

Desktop build packages have overrides of their own, which
[desktop/README.md](desktop/README.md#build-dependency-security) describes.

Convex 1.52.0 requests `ws` 8.23.1. The root package overrides that exact
version to 8.23.4 for the CLI's WebSocket connections. The override does
not replace the copy bundled into the Node client as a fallback. Node 24
and the browser provide their own WebSocket implementation. Remove the
override when Convex no longer requests 8.23.1.

### Localization

The planner, demo and Qivo Admin use the account language for interface text,
day and month names and number formatting. The organization still sets the
date format. The website, guides, emails and task history remain in English.
Qivo leaves user content as written.

Production and the public demo offer and save only approved languages.
English is the default and the only approved language.
In local development, tests, branch previews and staging, the planner and
Qivo Admin also offer 22 translations for review. To try the translations
during demo preparation, use a local demo in development mode.
The menu lists all 23 languages alphabetically by their native names.
A saved choice or link cannot enable an unavailable language.

Before sign-in, Qivo uses the last language saved locally, then the website's
`?lang=` hint, then English. It ignores the browser's language preference.
The planner and Qivo Admin keep separate local choices. Submitting signup
accepts the language shown for a new account. Complete email verification
in the same browser within an hour to keep that choice. Otherwise choose it
again in Preferences. Signing in uses the account's saved language or
English unless you explicitly choose a language on the sign-in form.
The demo keeps the selector available during setup and passes its language
to signup as a website hint. If Qivo can't check or save a change to an
account preference, it keeps the previous language and offers a retry.

The [loader](src/i18n/index.ts) fetches the catalogs needed for the current
app in English and the selected language. Each file has 15 seconds to load.
If Qivo can't read the account preference at startup or load the selected
language, it uses English and leaves the saved choice intact. If English fails,
**Try again** normally reloads the page. When Qivo holds a sign-in or password
reset link in memory, it retries in place, fetching failed catalogs directly
as JSON.

Each JSON file in [the English catalog](src/i18n/locales/en/) defines a
namespace. Name keys by meaning and update every language together. In React,
use `const t = useText('common')`, then `t('actions.hideNotice')`. Outside
React, use `messages('common')` and look up the text when you need it so it
reflects language changes. Register new namespaces in
[`Catalogs`](src/i18n/text.ts). The [build script](scripts/catalog-keys.mts)
derives the keys for retry validation from the English files.

To add a language, create `src/i18n/locales/<language-tag>/` with the same
files, keys and placeholders as English. Include the plural forms required
by `Intl.PluralRules` for that language. Add the tag to
[`catalogLocales`](convex/lib/locales.ts) and its name in that language to
[`languageNames`](src/i18n/locales.ts). Update the expected
[menu choices](src/i18n/LanguageAccount.test.tsx) and
[account preferences](convex/tests/preferences.test.ts). Run
`npx vitest run src/i18n convex/tests/preferences.test.ts` to check catalog
structure, language switching, fallback and account preferences. Add the tag
to [`approvedLocales`](convex/lib/locales.ts) only after those checks pass
and people have reviewed the terminology, plural forms, accessible text
and layouts in the app.

## Verification

```sh
npm run verify:local
```

This sequential gate checks that the installed packages match the lockfiles,
formatting, lint, UI conventions, that every TypeScript file is in a
typecheck, the types of the frontend, backend, desktop app, tests and tooling,
production build and hermetic tests on four workers, as the pre-push hook
runs them. CI runs the same checks and splits the tests across 16 parallel
jobs by default. When `CI_RUNNER` selects an alternate runner, CI uses four
test jobs. Pull requests from forks always use 16 test jobs on GitHub-hosted
runners. Each test job uses four workers.

The `static` job builds once, requires nonempty `dist/app.html`
and `dist/admin.html`, and runs `scripts/vercel-routing.test.mjs` to check the
built pages' inline scripts against the content security policy. The routing
test also runs in the regular suite.

The build typechecks the frontend before it bundles, and `biome ci` runs every Biome
lint rule, so the gate runs neither check a second time. `npm run typecheck`
and `npm run lint` still run them alone.
The backend check also fails when a `convex/` file that runs in
Convex's default runtime uses a Node global such as `Buffer` or a Node module.
Only the files that start with `'use node'` and the tests may, because Convex
bundles every other file for the default runtime, whichever files import it.
Convex runs the top-level `http`, `crons`, `schema`, `auth.config` and
`convex.config` files there whatever their directive. The check also fails on
an import it cannot follow, on `globalThis` or `self` used other than to read
a global by name, as in `const g = globalThis`, and on a component outside a
`convex/` directory with a `convex.config.ts`.
Types and `import type` may still name Node's types, and a file may import
`AsyncLocalStorage` and `AsyncResource` from `async_hooks`, which the default
runtime provides.
The check copies these rules from the Convex bundler and pins a hash of each
function or variable it copies them from. It fails when an installed `convex`
declares one differently, so a Convex update gets a review of the copy here
and of the module rules in `scripts/convex-api-modules.mjs`.
The backend check then runs `scripts/check-task-writes.mjs`. Task
descriptions are kept in `issue_descriptions` beside the task rows, each row
with copies of its task's project and archived state, and only
`convex/model/descriptions.ts` writes the two together. Its task writers
also move the Overview's counts, so a direct patch of a field the counts
read would leave them wrong. The check reads every database `insert`,
`patch` and `replace` and every call of `insertUnique` and `insertUsed`
with TypeScript's checker, also through a renamed import, a destructured method or
`db['patch']`. It fails on a task insert or replace, a task patch whose
fields may hold a description, a project or an archived state, and a write
to `issue_descriptions` anywhere else. It also fails on a direct task patch
whose fields may hold a status, pause, remaining hours, assignee, reviewer
or parent, which must go through `patchTaskRow` or `patchTask`, and on a
write whose table it cannot read from its type outside the three generic
writers it allows (`insertUnique`, `insertUsed` and `demoWriter`).
Then `scripts/check-task-reads.mjs` fails on a read of
`issues.description` outside `convex/model/descriptions.ts` and the
descriptions backfill: a property or element read, or a destructuring that
binds the field, of a value whose type may be a task row. Readers take a
task's text from its description row alone, through that file. Writers no
longer set `issues.description`, so a direct read would find nothing.
It needs no deployment credentials and does not reset any hosted data.
`npm run verify:static` runs every check of this gate except the tests.
When `npm run check:dependencies` fails, as after a pull or a branch switch
without a new install, run `npm ci` and `npm run desktop:install`. Builds,
tests and timings from an install that differs from the lockfiles do not show
what CI will do.

While you edit, run the tests that cover the change, and run
`npm run verify:local` before the change goes to review:

```sh
npx vitest run convex/tests/oauth.test.ts                # one file
npx vitest run convex/tests/oauth.test.ts -t 'refresh'   # tests whose name matches
npx vitest run --project node src/store                  # a directory, in one project
```

The projects are `node`, for everything outside `convex/`, and `convex`.
`npx vitest related FILE` runs every test that reaches FILE through its
imports. For a module that `src/store/planner.ts` imports, that is over a
hundred test files, and for a file that `convex/` code imports it includes
nearly every Convex test, because the Convex test helper loads all of
`convex/`.

The tests run convex-test with
[convex/convex-test#209](https://github.com/convex/convex-test/pull/209)
applied, so that each query and mutation reads the test clock. Without it,
two commits in one millisecond of a frozen fake clock put every later
transaction 1 ms ahead of the test
([convex/convex-test#192](https://github.com/convex/convex-test/issues/192)).
`scripts/convex-test-clock.mjs` applies it as Vitest loads convex-test, and
fails on any convex-test version other than the one it was checked against.
When an upgrade fixes #192, delete that patch as the file says. Otherwise
check its edit against the new version.

Do not run full gates concurrently across agents. `npm run test:contract`, demo
reset/seed commands and browser smoke tools can write to a backend; they are
not part of the safe migration gate and must target an authorized isolated
non-production deployment.

## Deployment

Successful main CI deploys the app, website and docs to persistent staging at
`https://preview.qivo.io`. Staging uses its own Vercel project, a separate
Convex backend and private credentials, and is access-protected. Feature
branches get isolated previews that include the website. Ordinary deployments
preserve test data. Branch previews are the exception, because each preview's
backend is deleted 3 days after the branch's last push.

Production follows a published GitHub Release. **Prepare release** (a manual
GitHub Actions workflow) drafts a release for exactly the commit staging
serves, and publishing that draft deploys the app, website and demo. The
deployment verifies CI, secret scanning and a successful staging deployment of
the same commit, and refuses any release older than the newest version tag.
Draft releases and prereleases do not deploy production. Vercel production
projects reject Git and deploy-hook deployment requests.

The separate **Prune releases** workflow runs its cleanup job only after
**Production release** succeeds, including on a rerun. Failed, canceled and
skipped deployments do not trigger cleanup. Each run keeps the deployed
release and the four GitHub releases published immediately before it,
including prereleases. It deletes older releases and their attached assets.
Even on a retry, cleanup ignores newer releases. It stops if the deployed
release is missing or was republished after the original production run
started. Drafts, Git tags and deployments stay untouched.

Setup, validation, failure handling and rollback are described in
`docs/deployment.md` of the private qivo-internal repository. Never expose
server secrets as `VITE_*`.

The manual **Desktop test build** workflow is disabled. See
[desktop/README.md](desktop/README.md) for the Windows and Linux packaging
instructions to use when desktop builds resume.

## Contributing

- Report a suspected security vulnerability by email, as
  [SECURITY.md](SECURITY.md) describes, never in a public issue or pull
  request.
- Changes to access control must fail closed.
- A change to the REST API, MCP or the guide updates `docs/rest-api.md`,
  `docs/mcp.md` or `docs/guide/` in the same change. Guide slugs, headings and
  agent-guide links are public URLs, which `node scripts/docs-contract.mjs`
  checks.
- Public interfaces and documentation call work items tasks, never issues.

## Repository boundary and license

The product source, tests, public documentation and required licensed/generated
assets are public. The qivo.io website and its assets are public too. Private operational notes,
design studies, business plans and project credentials live in the access-controlled `qivo-io/qivo-internal` repo.
A clean source snapshot was copied without importing the former repository's
Git history. The existing destination license is [Apache-2.0](LICENSE).
Third-party assets retain their own license and attribution. The demo
portraits in `scripts/demo/assets/` were generated for the fictional people in
the Northstar Labs fixture, which contains no customer data.
