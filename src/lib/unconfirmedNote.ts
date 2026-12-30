import { currentLocale, messages } from '../i18n/text'

const t = messages('helpers')

/* A note that survives a crash.

   A crash, a killed tab or a shutdown cannot warn while a change waits for
   the server's answer (lib/leaveGuard). So each change Qivo sends is noted
   in browser storage until the server confirms or refuses it, and the next
   start says which ones it never heard back about. A note names only the
   task's key and what kind of change it was, never any text or other task
   content. Notes are kept per organization and the person's profile there
   (the scope), and per page, so one page never reports another open page's
   changes: each page holds a Web Lock for as long as it lives, and only the
   notes of pages whose lock is gone are reported. */

/** Older pages stored the wording itself in place of the message keys. */
export type UnconfirmedChange = { task: string | null; what: string | string[] }

type Stored = UnconfirmedChange & { id: string; at: number }

const PREFIX = 'qivo.unconfirmed.v1:'
const LOCK_PREFIX = 'qivo-page:'
/** How long a note waits. A page waits seconds for the server's answers,
    so notes older than this belong to a page that is gone, and collect
    reports them even when the browser cannot tell which pages are open.
    Notes of a seat the person no longer holds, such as one in an
    organization they left, are dropped once this old: those tasks can no
    longer be shown to them, and a note left by someone else who used this
    browser is theirs to read until then. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000

type Dependencies = {
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
  /** This page's id. */
  page: string
  /** The ids of the pages still open, or null when the browser cannot tell. */
  livePages: () => Promise<ReadonlySet<string> | null>
  now?: () => number
}

/** Creates the note. Storage that is full or refused only loses the note,
    never a change. */
export function createUnconfirmedNote(deps: Dependencies) {
  const now = deps.now ?? (() => Date.now())
  const own = new Map<string, Map<string, Stored>>()
  let next = 0
  const keyOf = (scope: string) => `${PREFIX}${scope}:${deps.page}`

  function save(scope: string) {
    const entries = own.get(scope)
    try {
      if (entries?.size) deps.storage().setItem(keyOf(scope), JSON.stringify([...entries.values()]))
      else deps.storage().removeItem(keyOf(scope))
    } catch {
      // A note that cannot be stored cannot be reported either.
    }
  }

  /** The stored keys of every note in this browser. */
  function noteKeys(): string[] {
    const keys: string[] = []
    try {
      const storage = deps.storage()
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key?.startsWith(PREFIX)) keys.push(key)
      }
    } catch {
      // Unavailable storage holds no notes.
    }
    return keys
  }

  return {
    /** Notes a change just sent in `scope`. Answers the function that
        clears it once the server confirmed or refused it. */
    add(scope: string, change: UnconfirmedChange): () => void {
      const id = String(++next)
      const entries = own.get(scope) ?? new Map<string, Stored>()
      own.set(scope, entries)
      entries.set(id, { ...change, id, at: now() })
      save(scope)
      return () => {
        if (!own.get(scope)?.delete(id)) return
        save(scope)
      }
    },

    /** Clears every note in this browser, for a sign-out. */
    forgetAll() {
      own.clear()
      for (const key of noteKeys()) {
        try {
          deps.storage().removeItem(key)
        } catch {
          // Nothing more can be done about storage that refuses.
        }
      }
    },

    /** Answers the changes that pages which have closed noted in `scopes`,
        each with its scope, and clears those notes, so each is told once.
        When the browser cannot tell which pages are open, it reports only a
        page whose notes are all older than KEEP_MS, because a page that
        wrote a newer note may still be waiting for its answer. Notes in
        other scopes stay until they are older than KEEP_MS, and then go
        unread (KEEP_MS says why). */
    async collect(scopes: Iterable<string>): Promise<(UnconfirmedChange & { scope: string })[]> {
      const live = await deps.livePages()
      const wanted = new Set(scopes)
      const found: (UnconfirmedChange & { scope: string })[] = []
      for (const key of noteKeys()) {
        const rest = key.slice(PREFIX.length)
        const scope = rest.slice(0, rest.lastIndexOf(':'))
        const page = rest.slice(scope.length + 1)
        if (page === deps.page) continue
        let entries: Partial<Stored>[] = []
        try {
          const parsed: unknown = JSON.parse(deps.storage().getItem(key) || 'null')
          if (Array.isArray(parsed)) entries = parsed
        } catch {
          // A note that cannot be read says nothing.
        }
        const kept = entries.filter(
          (entry): entry is Partial<Stored> & Pick<Stored, 'what'> =>
            typeof entry?.what === 'string' ||
            (Array.isArray(entry?.what) &&
              entry.what.length > 0 &&
              entry.what.every((key) => typeof key === 'string')),
        )
        const fresh = kept.some((entry) => now() - Number(entry.at) < KEEP_MS)
        const gone = live ? !live.has(page) : !fresh
        if (wanted.has(scope) ? !gone : fresh) continue
        try {
          deps.storage().removeItem(key)
        } catch {
          // The note stays, and the next start reads it again.
        }
        if (!wanted.has(scope)) continue
        for (const entry of kept)
          found.push({
            task: typeof entry.task === 'string' ? entry.task : null,
            what: entry.what,
            scope,
          })
      }
      return found
    },
  }
}

const browser = typeof document !== 'undefined' && typeof navigator !== 'undefined'
const locks = browser && 'locks' in navigator ? navigator.locks : null
const page = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Math.random())

// Held until the page closes or crashes; the browser then frees it.
void locks?.request(`${LOCK_PREFIX}${page}`, () => new Promise<never>(() => {})).catch(() => {})

/** The note this page keeps. */
export const unconfirmedNote = createUnconfirmedNote({
  storage: () => localStorage,
  page,
  livePages: async () => {
    if (!locks) return null
    try {
      const { held = [] } = await locks.query()
      return new Set(
        held.flatMap(({ name }) =>
          name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : [],
        ),
      )
    } catch {
      return null
    }
  },
})

/** The sentence that tells the person about `changes` a closed page could
    not confirm, or null when there are none. It never says they were lost,
    because the server may have saved them. */
export function unconfirmedText(changes: { task: string | null; what: string }[]): string | null {
  if (!changes.length) return null
  const [only] = changes
  if (changes.length === 1 && only.task)
    return t('unconfirmedTask', { task: only.task, what: only.what })
  const named = [...new Set(changes.map((c) => (c.task ? `${c.task} (${c.what})` : c.what)))]
  const shown = named.slice(0, 5)
  if (named.length > shown.length)
    shown.push(
      t('unconfirmedMore', {
        number: (named.length - shown.length).toLocaleString(currentLocale()),
      }),
    )
  const locale = currentLocale()
  const list = new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale).format(shown)
  return t('unconfirmed', { count: changes.length, list })
}
