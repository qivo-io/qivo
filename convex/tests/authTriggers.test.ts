/* The Better Auth component's row triggers (authTriggers.ts) run once for
 * each row a bulk delete removes, in that delete's transaction, and every
 * call loads its module's imports again. A trigger whose module loads
 * Better Auth pays for that load for each session, so a ban of 200
 * sessions can fail on Convex's time limit for one transaction. A
 * demo start calls demo.ts once for each of its calls, every app boot calls
 * identity.ts claimMySeats, and each makes the component lookup for the
 * caller's session (betterAuth/sessions.ts). Every REST and MCP call checks
 * its credential through nested calls (machine/auth.ts, oauthAccess.ts) and
 * the component lookups of a person's login and an OAuth token (betterAuth/
 * lookups.ts). This keeps Better Auth, auth.ts and the adapter's client out
 * of everything these modules load, and out of every module the REST and
 * MCP routes run in a nested call. Convex loads the HTTP router (http.ts)
 * with its static imports for every HTTP action, so this keeps them out of
 * those too; only the sign-in, OAuth and metadata handlers import auth.ts,
 * inside the handler. */
/// <reference types="vite/client" />

import { describe, expect, it } from 'vitest'

const sources = import.meta.glob(['../**/*.ts', '!../tests/**', '!../**/_generated/**'], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>

/** How a walk reads imports. `dynamic` false leaves out `import()`, for a
 * module whose handlers may load more than the module does when it loads. */
type Walk = { dynamic?: boolean }

/** The modules a module imports or re-exports at run time, `import type`
 * and `export type` left out, as written: a relative path or a package
 * name. A dynamic `import()` counts too, unless `dynamic` is false. An
 * inline `import { type X }` counts, because under verbatimModuleSyntax it
 * still loads the module. */
function runtimeImports(source: string, { dynamic = true }: Walk = {}): string[] {
  const out: string[] = []
  for (const match of source.matchAll(/^import\s+(type\s+)?[^'"]*?from\s+'([^']+)'/gms))
    if (!match[1]) out.push(match[2])
  for (const match of source.matchAll(/^import\s+'([^']+)'/gm)) out.push(match[1])
  if (dynamic) out.push(...dynamicImports(source))
  const reexport = /^export\s+(type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s+'([^']+)'/gm
  for (const match of source.matchAll(reexport)) if (!match[1]) out.push(match[2])
  return out
}

/** The modules a module names in a dynamic `import()`, as written. */
const dynamicImports = (source: string): string[] =>
  [...source.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map((match) => match[1])

/** The path of the module `spec` names from module `from`, as the glob keys
 * it, or null for a package. A `.js` name finds its `.ts` source, as the
 * bundler does. */
function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const parts = from.split('/').slice(0, -1)
  for (const part of spec.split('/'))
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  const base = parts.join('/')
  const candidates = [base, `${base}.ts`, `${base}/index.ts`, base.replace(/\.js$/, '.ts')]
  return candidates.find((path) => path in sources) ?? base
}

/** Every module `entry` loads at run time, and every package they name. */
function loaded(entry: string, walk: Walk = {}) {
  const modules = new Set<string>()
  const packages = new Set<string>()
  const visit = (path: string) => {
    if (modules.has(path)) return
    modules.add(path)
    for (const spec of runtimeImports(sources[path] ?? '', walk)) {
      const local = resolve(path, spec)
      if (local === null) packages.add(spec)
      else visit(local)
    }
  }
  visit(entry)
  return { modules, packages }
}

/** The Better Auth packages and its Convex adapter among `loaded`. */
function betterAuthIn({ packages }: ReturnType<typeof loaded>) {
  return [...packages].filter((name) =>
    /^(@better-auth|better-auth|@convex-dev\/better-auth)\b/.test(name),
  )
}

/** The function references in `source`: the module each names and the
 * top-level declaration it is in, a reference in a top-level comment
 * counting for the declaration after it. They are internal.a.b.fn and
 * components.betterAuth.a.fn as written, and makeFunctionReference's
 * 'a/b:fn'. `unread` holds a makeFunctionReference whose name is no such
 * string. Text that only looks like a reference counts too, which can only
 * make a walk reach more. */
function references(source: string) {
  const declarations = [
    ...source.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/gm),
  ]
  const found: { module: string; declaration: string }[] = []
  const unread: string[] = []
  const add = (index: number, module: string) => {
    const line = source.slice(source.lastIndexOf('\n', index) + 1)
    const declaration = /^(\/\*| \*|\/\/)/.test(line)
      ? declarations.find((d) => d.index > index)
      : declarations.findLast((d) => d.index <= index)
    found.push({ module, declaration: declaration?.[1] ?? '(module)' })
  }
  for (const match of source.matchAll(/\binternal\.([\w.]+)\.\w+/g))
    add(match.index, `../${match[1].replace(/\./g, '/')}.ts`)
  for (const match of source.matchAll(/\bcomponents\.betterAuth\.([\w.]+)\.\w+/g))
    add(match.index, `../betterAuth/${match[1].replace(/\./g, '/')}.ts`)
  for (const match of source.matchAll(
    /\bmakeFunctionReference\s*(?:<[\s\S]*?>)?\s*\(\s*([^,)]*)/g,
  )) {
    const name = /^'([\w/]+):\w+'$/.exec(match[1].trim())
    if (name) add(match.index, `../${name[1]}.ts`)
    else unread.push(match[1].trim())
  }
  return { found, unread }
}

/* Declarations that name a module loading Better Auth, in code the REST and
 * MCP routes load, though the routes never run them, as `references` names
 * them, each with what runs it. The walk does not follow them, and the test
 * fails once one is gone. */
const NOT_RUN_BY_MACHINE_CALLS: Record<string, string> = {
  '../demo.ts expire': "a demo's scheduled end",
  '../demo.ts retirePreparation': 'unused demo cleanup scheduled by preparation or visitor startup',
  '../lib/demo.ts clampDemoSession': 'a sign-in on the demo (authTriggers.ts)',
  '../lib/functions.ts operatorCheckRef': 'platformAction, for platform operators',
  '../lib/functions.ts platformAction': 'platform operators',
  '../model/admin.ts operatorEmail': "a platform operator's audit row",
  '../model/usage.ts sessionsPage': 'the usage report (usage.ts sessions)',
  '../panoramaImages.ts operatorEmail': "a platform operator's audit row",
}

/** Every module whose functions the REST and MCP routes run, with the
 * reference that first reached it: each module machine/*.ts and everything
 * it loads names, then each module those modules and everything they load
 * name, to a fixpoint. `excused` holds the NOT_RUN_BY_MACHINE_CALLS entries
 * the walk met, and `unread` the references by name it could not read. */
function machineCalls() {
  const reached = new Map<string, string>()
  const excused = new Set<string>()
  const unread: string[] = []
  const scanned = new Set<string>()
  const queue = Object.keys(sources).filter((path) => path.startsWith('../machine/'))
  for (let next = queue.shift(); next !== undefined; next = queue.shift())
    for (const path of loaded(next).modules) {
      if (scanned.has(path)) continue
      scanned.add(path)
      const named = references(sources[path] ?? '')
      unread.push(...named.unread.map((name) => `${path} ${name}`))
      for (const { module, declaration } of named.found) {
        const by = `${path} ${declaration}`
        if (by in NOT_RUN_BY_MACHINE_CALLS) excused.add(by)
        else if (!reached.has(module)) {
          reached.set(module, by)
          queue.push(module)
        }
      }
    }
  return { reached, excused, unread }
}

/* Every module lib/sessionEnd.ts, the session delete trigger's work, loads
 * at run time. A module added here costs every deleted session its load.
 * lib/oauth.ts brings lib/functions.ts and with it lib/authUser.ts, the
 * session wrappers' check, which loads nothing else. */
const SESSION_END_MODULES = [
  '../_generated/api',
  '../_generated/server',
  '../lib/authUser.ts',
  '../lib/billingAccess.ts',
  '../lib/connectionRequest.ts',
  '../lib/demo.ts',
  '../lib/demoRefusals.ts',
  '../lib/deployment.ts',
  '../lib/email.ts',
  '../lib/functions.ts',
  '../lib/limits.ts',
  '../lib/oauth.ts',
  '../lib/sessionEnd.ts',
  '../lib/signInPolicy.ts',
  '../lib/signIns.ts',
  '../lib/usage.ts',
  '../model/notificationSessionEnd.ts',
]

describe('the auth triggers, the demo start, the boot claim and the machine calls', () => {
  it.each([
    ['../authTriggers.ts', '../lib/sessionEnd.ts'],
    ['../demo.ts', '../lib/authUser.ts'],
    ['../notifications.ts', '../lib/authUser.ts'],
    ['../identity.ts', '../lib/authUser.ts'],
    ['../betterAuth/sessions.ts', '../betterAuth/_generated/server'],
    ['../oauthAccess.ts', '../lib/access.ts'],
    ['../connectedApps.ts', '../model/connectedApps.ts'],
    ['../machine/auth.ts', '../lib/access.ts'],
    ['../betterAuth/lookups.ts', '../betterAuth/schema.ts'],
  ])('%s loads neither Better Auth nor auth.ts', (entry, uses) => {
    const found = loaded(entry)
    expect(found.modules.has(uses)).toBe(true)
    expect(found.modules.has('../auth.ts')).toBe(false)
    expect(betterAuthIn(found)).toEqual([])
  })

  /* A ban runs the session delete trigger up to 200 times in one
   * transaction, each call loading lib/sessionEnd.ts's modules again, so
   * what it deletes for a session lives in modules that load nothing more
   * (model/notificationSessionEnd.ts imports only types). */
  it('keep the session delete trigger to the modules it loads now', () => {
    expect([...loaded('../lib/sessionEnd.ts').modules].sort()).toEqual(SESSION_END_MODULES)
  })

  it('reach every module the REST and MCP routes run, nested call after nested call', () => {
    const { reached, excused, unread } = machineCalls()
    const failures = [...reached].flatMap(([module, by]) => {
      if (!(module in sources)) return [`${by} names ${module}, which is no module`]
      const found = loaded(module)
      const unknown = [...found.modules].filter(
        (path) => !(path in sources) && !/_generated\//.test(path),
      )
      return [
        ...(found.modules.has('../auth.ts') || betterAuthIn(found).length > 0
          ? [`${module} loads Better Auth, named by ${by}`]
          : []),
        ...unknown.map((path) => `${module} loads ${path}, which the walk cannot read`),
      ]
    })
    expect(failures).toEqual([])
    expect(unread).toEqual([])
    expect(Object.keys(NOT_RUN_BY_MACHINE_CALLS).filter((by) => !excused.has(by))).toEqual([])
    // named by machine/*.ts, by a module they load (lib/access.ts), by name
    // (model/labels.ts), and by a module a nested call runs
    for (const module of [
      '../oauthAccess.ts',
      '../machine/auth.ts',
      '../betterAuth/lookups.ts',
      '../labelRemovals.ts',
      '../backgroundPreviews.ts',
    ])
      expect(reached.has(module), module).toBe(true)
  })

  it('read each way a reference is written, and the declaration it is in', () => {
    const source = [
      "import { makeFunctionReference } from 'convex/server'",
      '/* Not `internal.notes.old`: */',
      "const ref = makeFunctionReference<'query', { id: string }>('lib/named:fn')",
      'export const run = action({',
      '  handler: async (ctx) => {',
      '    // components.betterAuth.lookups.userBan',
      '    await ctx.runQuery(internal.machine.records.list, {})',
      '    await ctx.runQuery(components.betterAuth.adapter.findOne, {})',
      '    await ctx.runQuery(makeFunctionReference(name), {})',
      '  },',
      '})',
    ].join('\n')
    expect(references(source)).toEqual({
      found: [
        { module: '../notes.ts', declaration: 'ref' },
        { module: '../machine/records.ts', declaration: 'run' },
        { module: '../betterAuth/lookups.ts', declaration: 'run' },
        { module: '../betterAuth/adapter.ts', declaration: 'run' },
        { module: '../lib/named.ts', declaration: 'ref' },
      ],
      unread: ['name'],
    })
  })

  it('see a module that would load Better Auth', () => {
    // adminAuth.ts calls Better Auth's API through auth.ts
    const found = loaded('../adminAuth.ts')
    expect(found.modules.has('../auth.ts')).toBe(true)
    expect(betterAuthIn(found).some((name) => name.startsWith('better-auth'))).toBe(true)
    // the component adapter's functions build Better Auth's options
    expect(loaded('../betterAuth/adapter.ts').modules.has('../auth.ts')).toBe(true)
  })

  it('follow a module reached only through a re-export', () => {
    // demo.ts reaches lib/panoramaImage.ts only through lib/panorama.ts's
    // `export { ... } from './panoramaImage'`
    expect(loaded('../demo.ts').modules.has('../lib/panoramaImage.ts')).toBe(true)
  })
})

describe('the HTTP router', () => {
  const STATIC = { dynamic: false }

  it('loads neither Better Auth nor auth.ts when a request starts', () => {
    const found = loaded('../http.ts', STATIC)
    for (const uses of [
      '../lib/authRoutes.ts',
      '../machine/rest.ts',
      '../machine/mcp.ts',
      '../machine/uploads.ts',
    ])
      expect(found.modules.has(uses), uses).toBe(true)
    expect(
      [...found.modules].filter((path) => ['../auth.ts', '../lib/oauthProvider.ts'].includes(path)),
    ).toEqual([])
    expect(betterAuthIn(found)).toEqual([])
  })

  it('imports auth.ts and nothing else inside its handlers', () => {
    const source = sources['../http.ts']
    // every import( is one the walk reads, so none hides in another form
    expect(dynamicImports(source).length).toBe(source.match(/\bimport\(/g)?.length)
    expect(new Set(dynamicImports(source))).toEqual(new Set(['./auth']))
    // the default walk counts them, as it must for the machine calls
    expect(loaded('../http.ts').modules.has('../auth.ts')).toBe(true)
  })

  it.each([
    ["import { createAuth } from './auth'", ['./auth'], ['./auth']],
    ["import { type AuthFunctions } from './auth'", ['./auth'], ['./auth']],
    ["import type { AuthFunctions } from './auth'", [], []],
    ["const { createAuth } = await import('./auth')", [], ['./auth']],
  ])('read %s as the static walk and the default walk do', (source, statically, always) => {
    expect(runtimeImports(source, STATIC)).toEqual(statically)
    expect(runtimeImports(source)).toEqual(always)
  })
})
