// The browser benchmark's options (scripts/benchmark-browser.mjs), read
// from its command line here so a test can check them without starting a
// browser. The benchmark's header says what each option measures.
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { programsFor } from './page.mjs'

/** The browsers the benchmark drives, by their Playwright names. */
export const BROWSERS = ['chromium', 'firefox', 'webkit']

/** The fewest visible tasks a --sizes case takes. The sample changes the
    status of 12 open tasks the Roadmap shows (benchmark-browser.mjs
    remoteWhilePending's one and refusalWithTen's eleven), and the
    stand-in makes every sixth task Done and the sixth of every ten a
    parent, which the sample's status changes skip, so 13 tasks hold 11
    tasks they can change and 14 hold 12. */
export const LEAST_SIZE = 14

/** The most visible tasks a --sizes case takes. Every task of a case is in
    the one top-level project the app opens, and the stand-in makes every
    sixth task Done (scripts/perf/server.mjs STATUSES), so 958 tasks are
    799 open with 159 Done, fewer than 300 open in each sub-project. The
    sample's create of one open task, and another person's create after
    it, each take that project to the design size's 800 open tasks and no
    further, since each is deleted before the next. One task more would
    take it past. */
export const MOST_SIZE = 958

/** The default --sizes, the visible tasks of each case: an everyday
    project and the largest the design size allows. */
export const DEFAULT_SIZES = [100, MOST_SIZE]

/** The status the sample's status changes write for a row in each status
    (benchmark-browser.mjs statusWrites). Each moves an open task to
    another open status, so no change moves a project's open or Done
    tasks, and the changes skip a Done row. */
export const STATUS_WRITES = {
  backlog: 'progress',
  todo: 'progress',
  progress: 'todo',
  review: 'progress',
}

/** The stand-in's page parameters of every --sizes case beside its tasks:
    the everyday sub-projects of a project and one hidden sub-project, so
    the project the person cannot see holds no more than one of the
    visible ones' sub-projects. */
export const SIZE_CASE_SHAPE = '&subprojects=3&hidden=1'

/** The stand-in's page parameters of --fixture varied's Board page beside
    each --sizes case's tasks: the varied workspace (scripts/perf/server.mjs
    shape=varied) with the stand-in's own sub-projects and hidden program. */
export const VARIED_CASE_SHAPE = '&shape=varied'

/** --fixture varied's Team sync page: its tasks and its page parameters,
    one project of 3 sub-projects, a fifth of its tasks Done, saved as Team
    sync's scope, and one hidden sub-project as full as a visible one. The
    project holds the design size's open and Done tasks of a project at
    their sum, since the meeting reads both. */
export const SYNC_CASE = {
  tasks: 1000,
  shape: '&subprojects=3&done=0.2&hidden=1&syncscope=program',
}

/** The page parameters that put `tasks` visible tasks in a stand-in
    workspace, spread over programsFor's top-level projects. */
export const workspaceParameters = (tasks) => `tasks=${tasks}&programs=${programsFor(tasks)}`

/** --fixture's values. */
const FIXTURES = ['default', 'varied']

/** An option the benchmark cannot run with. Its message says why. */
export class OptionsError extends Error {}

/** The end of the refusal of option text `text`, which is undefined when
    the option ends the command line. */
const given = (text) => (text === undefined ? ', and none followed it' : `, not ${text}`)

/** The whole numbers of at least 1 that option `name`'s `text` lists,
    separated by commas, or the one it holds when `one` is set. Throws an
    OptionsError for anything else, such as an empty item or no value. */
function counts(name, text, one = false) {
  const values = text === undefined ? [] : text.split(',').map(Number)
  const whole = values.every((value) => Number.isInteger(value) && value >= 1)
  if (values.length === 0 || !whole || (one && values.length > 1))
    throw new OptionsError(
      `--${name} takes ${one ? 'a whole number' : 'whole numbers'} of at least 1${given(text)}`,
    )
  return values
}

/** The number option `name`'s `text` holds, at least `least`, or above it
    with `above` set. Throws an OptionsError for anything else, such as
    text that is not a number or no value. */
function number(name, text, least, above = false) {
  const value = Number(text)
  if (
    text === undefined ||
    text.trim() === '' ||
    !Number.isFinite(value) ||
    value < least ||
    (above && value === least)
  )
    throw new OptionsError(
      `--${name} takes a number ${above ? 'above' : 'of at least'} ${least}${given(text)}`,
    )
  return value
}

/** The visible tasks of each --sizes case `text` lists, each from
    LEAST_SIZE to MOST_SIZE. Throws an OptionsError that says why for any
    other. */
function sizesOf(text) {
  const sizes = counts('sizes', text)
  for (const size of sizes) {
    if (size < LEAST_SIZE)
      throw new OptionsError(
        `--sizes takes at least ${LEAST_SIZE} tasks, not ${size}. The sample changes the status of 12 open tasks the Roadmap shows, which a smaller workspace does not hold.`,
      )
    if (size > MOST_SIZE)
      throw new OptionsError(
        `--sizes takes at most ${MOST_SIZE} tasks, not ${size}. Every task of a case is in the one project the app opens, and past ${MOST_SIZE} the sample's create takes that project past the design size's 800 open tasks of a project (AGENTS.md).`,
      )
  }
  return sizes
}

/** The benchmark's options from `argv` (process.argv's arguments after
    the script). Throws an OptionsError, before anything is built, for a
    browser it does not drive, a fixture it does not have, a CPU slowdown
    that is not a number of at least 1 or that a browser cannot apply, a
    latency below 0, a bandwidth of 0 or less, sizes outside LEAST_SIZE to
    MOST_SIZE, and samples, a timeout, messages or thread figures that are
    not whole numbers of at least 1. */
export function benchmarkOptions(argv) {
  const option = (name, fallback) => {
    const index = argv.indexOf(`--${name}`)
    return index < 0 ? fallback : argv[index + 1]
  }
  const browser = option('browser', 'chromium')
  if (!BROWSERS.includes(browser))
    throw new OptionsError(`--browser takes ${BROWSERS.join(', ')}${given(browser)}`)
  const fixture = option('fixture', 'default')
  if (!FIXTURES.includes(fixture))
    throw new OptionsError(`--fixture takes ${FIXTURES.join(' or ')}${given(fixture)}`)
  // only Chromium's CDP session slows the CPU, so the others run at 1
  const cpu = number('cpu', option('cpu', browser === 'chromium' ? '4' : '1'), 1)
  if (browser !== 'chromium' && cpu !== 1)
    throw new OptionsError(`--cpu ${cpu} needs Chromium; ${browser} runs at --cpu 1`)
  const files = option('files', '')
  // --baseline, with the revision when one follows it
  const baselineAt = argv.indexOf('--baseline')
  const baselineRevision =
    baselineAt < 0
      ? null
      : argv[baselineAt + 1] && !argv[baselineAt + 1].startsWith('--')
        ? argv[baselineAt + 1]
        : ''
  return {
    browser,
    root: resolve(option('root', join(dirname(fileURLToPath(import.meta.url)), '../..'))),
    sizes: sizesOf(option('sizes', DEFAULT_SIZES.join(','))),
    samples: counts('samples', option('samples', '5'), true)[0],
    cpu,
    latency: number('latency', option('latency', '100'), 0),
    bandwidth: number('mbps', option('mbps', '8'), 0, true),
    output: option('output', '/tmp/qivo-browser-benchmark.json'),
    // long enough for a large --sizes case on the slow network, whose
    // results take seconds each at 8 Mbps
    timeout: counts('timeout', option('timeout', '60000'), true)[0],
    // unread messages the bulk-read scenario adds just before it runs, so
    // the earlier scenarios load the same workspace as before it existed
    messages: counts('messages', option('messages', '500'), true)[0],
    host: option('host', '127.0.0.1'),
    varied: fixture === 'varied',
    // --thread: the figures the task window's thread phase measures, alone
    threadFigures: argv.includes('--thread') ? counts('thread', option('thread')) : null,
    phone: argv.includes('--phone'),
    // the stand-in's file parameters every page takes
    filesQuery: files ? `&${files.replace(/^[?&]/, '')}` : '',
    baselineRevision,
    serve: argv.includes('--serve'),
    // --trace prints each phase as it starts, to find a step that stalls
    trace: argv.includes('--trace'),
  }
}
