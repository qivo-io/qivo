import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../../convex/lib/limits'
import { plannerFixture as fixture, type Snapshot, underProgram } from './plannerFixture.setup'

type Planner = typeof import('./planner')['P']

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('./guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

// the browser's image re-encoding, which hands back `compression.to` when a
// case sets it and the file it was given otherwise
const compression = vi.hoisted(() => ({ to: null as File | null }))
vi.mock('../lib/images', async (original) => ({
  ...(await original<typeof import('../lib/images')>()),
  compressImage: async (file: File) => compression.to ?? file,
}))

const NOW = '2026-09-14T08:00:00.000Z'

/* Awaited restores and uploads quote the server's refusal after a sentence of
   their own. The server's text is often a lowercase fragment, so the toast
   capitalizes it and ends it with one period. */
describe('refusal sentences in restore and upload toasts', () => {
  let P: Planner
  let snap: Snapshot
  let showToast: ReturnType<typeof vi.fn>
  // how the server answers each mutation by name, from its arguments;
  // unlisted ones resolve null
  let answers: Record<string, (args: Record<string, unknown>) => Promise<unknown>>

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    showToast = vi.fn()
    vi.stubGlobal('window', { showToast })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    snap = underProgram(fixture())
    snap.issues = [
      {
        id: 'task-1',
        org_id: snap.orgs[0].id,
        project_id: snap.projects[0].id,
        num: 1,
        title: 'Calibrate the sensor',
        description: '',
        status: 'todo',
        priority: 'low',
        paused: false,
        created_at: NOW,
        updated_at: NOW,
      },
    ]
    answers = {}
    network.query.mockResolvedValue(null)
    network.onUpdate.mockImplementation((ref, _args, next) => {
      const name = getFunctionName(ref)
      // a task window's thread and history start empty
      if (name === 'snapshot:threadComments') next({ comments: [], earlier: false })
      else if (name === 'snapshot:threadHistory') next({ events: [], earlier: false, next: null })
      else next(structuredClone(snap))
      return () => {}
    })
    network.mutation.mockImplementation((ref, args) => {
      const answer = answers[getFunctionName(ref)]
      return answer ? answer(args) : Promise.resolve(null)
    })
    const store = await import('./planner')
    P = store.P
    await store.initStore()
    // the uploads below are on task-1, which its window shows from its own
    // answer, as the app shows every task
    P.watchComments('task-1', snap.orgs[0].id)
    await vi.waitFor(() => expect(P.taskDetail('task-1', snap.orgs[0].id)?.view).toBeTruthy())
  })

  afterEach(() => {
    compression.to = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const refuse = (code: string, message: string) => () =>
    Promise.reject(new ConvexError({ code, message }))
  const file = () => new File(['field notes'], 'notes.txt', { type: 'text/plain' })

  it('capitalizes a task restore refusal and ends it with a period', async () => {
    answers['issues:unarchive'] = refuse(
      'rule',
      'this task and its subtasks are too large to change in one request; detach some subtasks first',
    )
    expect(await P.unarchiveIssue('task-archived', 'Old task', snap.projects[0].id)).toBe(false)
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "Couldn't restore. This task and its subtasks are too large to change in one request; detach some subtasks first.",
      'error',
    )
  })

  it('tells, as a notice, that a restored subtask left a full parent', async () => {
    answers['issues:unarchive'] = () =>
      Promise.resolve({ issue: { id: 'task-archived' }, left_parent: 'full' })
    expect(await P.unarchiveIssue('task-archived', 'Old task', snap.projects[0].id)).toBe(true)
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      '"Old task" is back as a top-level task, because its parent already has 100 active subtasks.',
      'info',
    )
  })

  it('tells, as a notice, that a restored subtask left a parent deleted since', async () => {
    answers['issues:unarchive'] = () =>
      Promise.resolve({ issue: { id: 'task-archived' }, left_parent: 'deleted' })
    expect(await P.unarchiveIssue('task-archived', 'Old task', snap.projects[0].id)).toBe(true)
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      '"Old task" is back as a top-level task, because its parent was deleted after this task was archived.',
      'info',
    )
  })

  it('says nothing more when a restored task kept its parent', async () => {
    answers['issues:unarchive'] = () =>
      Promise.resolve({ issue: { id: 'task-archived' }, left_parent: false })
    expect(await P.unarchiveIssue('task-archived', 'Old task', snap.projects[0].id)).toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('quotes the demo’s change limit, not a missing permission', async () => {
    answers['appearance:save'] = () =>
      Promise.reject(
        new ConvexError({
          code: 'forbidden',
          reason: 'demo_limit',
          message: 'Your demo has reached its change limit. Try again later.',
        }),
      )
    await expect(P.setAppearance({ mode: 'dark', image_source: 'none' })).rejects.toThrow()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Your demo has reached its change limit. Try again later.',
      'error',
    )
  })

  it('adds no second period to a project restore refusal that has one', async () => {
    answers['projects:unarchive'] = refuse('rule', 'Ask a project lead to restore it.')
    expect(await P.unarchiveProject(snap.projects[0].id, { orgId: P.homeOrg })).toBe(false)
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "Couldn't restore. Ask a project lead to restore it.",
      'error',
    )
  })

  it('keeps the single Hindi full stop on an upload refusal', async () => {
    const { createAppI18n } = await import('../i18n')
    const { setAppI18n } = await import('../i18n/active')
    setAppI18n(await createAppI18n(['hi']))
    answers['files:uploadUrl'] = () =>
      Promise.reject(
        new ConvexError({
          code: 'forbidden',
          reason: 'demo_expired',
          message: 'Your demo has expired.',
        }),
      )
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      '"notes.txt" अपलोड नहीं हो सका। आपका डेमो समाप्त हो गया है।',
      'error',
    )
  })

  it('names the file and the reason when the server refuses an upload', async () => {
    answers['files:uploadUrl'] = refuse('forbidden', 'no write access to this project')
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Couldn\'t upload "notes.txt". No write access to this project.',
      'error',
    )
  })

  /* The arguments the store sent `name` with, by its last call. */
  const sentWith = (name: string) =>
    network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === name).at(-1)?.[1]
  /* An upload URL's receiver that refuses the POST with `error`. */
  const receiverRefuses = (error: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error }, { status: 400 })),
    )
  const LOST =
    'The upload did not finish. Check your connection and try again, or send a smaller file.'
  const BUDGET =
    'the demo stores at most 5 MiB of files in total, and 0.4 MiB of it is free. Remove a file, a picture or your background, or delete items for good in Settings → Projects → Deleted items, then try again.'
  const ticket = '0b7d6f4e-1c2a-4d3b-9e8f-7a6b5c4d3e2f'
  const ticketUrl = `https://api.example.test/attachment-uploads/${ticket}?e=1&m=me&t=token`

  it("quotes the demo budget's and the upload cap's sentences in full, capitalized, naming the file", async () => {
    for (const message of [BUDGET, LIMITS.uploadsInProgress.refusal]) {
      showToast.mockClear()
      answers['files:uploadUrl'] = refuse('rule', message)
      expect(await P.addAttachment('task-1', file())).toBeNull()
      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        `Couldn't upload "notes.txt". ${message.charAt(0).toUpperCase()}${message.slice(1)}`,
        'error',
      )
    }
  })

  it('declares the size and name of the file it sends, and quotes the sentence its upload URL refused', async () => {
    answers['files:uploadUrl'] = () => Promise.resolve('https://upload.example.test/u')
    receiverRefuses('the upload must be exactly the 11 bytes declared')
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(sentWith('files:uploadUrl')).toMatchObject({ size: 11, name: 'notes.txt' })
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Couldn\'t upload "notes.txt". The upload must be exactly the 11 bytes declared.',
      'error',
    )
  })

  it('declares the size and name of the compressed file, and sends that file', async () => {
    const small = new File(['webp'], 'shot.webp', { type: 'image/webp' })
    compression.to = small
    answers['files:uploadUrl'] = () => Promise.resolve('https://upload.example.test/u')
    // the attach refuses, so the upload ends after it
    answers['files:attach'] = () =>
      Promise.resolve({ refused: { code: 'rule', message: 'a file must be smaller' } })
    const post = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ storageId: 'stored-1' }),
    )
    vi.stubGlobal('fetch', post)
    const shot = new File([new Uint8Array(4096)], 'shot.png', { type: 'image/png' })
    expect(await P.addAttachment('task-1', shot)).toBeNull()
    expect(sentWith('files:uploadUrl')).toMatchObject({ size: 4, name: 'shot.webp' })
    expect(post).toHaveBeenCalledOnce()
    expect(post.mock.calls[0][1]?.body).toBe(small)
    expect(sentWith('files:attach')).toMatchObject({ name: 'shot.webp', mime: 'image/webp' })
  })

  it("attaches a file under its upload ticket's id, and under an id of its own in the demo", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ storageId: 'stored-1' })),
    )
    answers['files:attach'] = (args) =>
      Promise.resolve({
        attachment: {
          id: args.id,
          issue_id: 'task-1',
          name: 'notes.txt',
          mime: 'text/plain',
          size_bytes: 11,
          storage_id: 'stored-1',
          inline: false,
          created_at: NOW,
        },
      })
    answers['files:uploadUrl'] = async () => ticketUrl
    expect(await P.addAttachment('task-1', file())).toBe(ticket)
    expect(sentWith('files:attach')).toMatchObject({ id: ticket, storage_id: 'stored-1' })
    // a demo reservation is no ticket
    answers['files:uploadUrl'] = () =>
      Promise.resolve(`https://demo.example.test/demo-uploads/${ticket}?e=1&m=login&t=token`)
    const own = await P.addAttachment('task-1', file())
    expect(own).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(own).not.toBe(ticket)
    expect(sentWith('files:attach')).toMatchObject({ id: own })
  })

  it('says the upload did not finish when its POST ends without the receiver’s answer', async () => {
    answers['files:uploadUrl'] = () => Promise.resolve('https://upload.example.test/u')
    answers['files:avatarUploadUrl'] = () => Promise.resolve('https://upload.example.test/a')
    const picture = new File(['png bytes'], 'me.png', { type: 'image/png' })
    // the connection drops, the hosting front end answers instead, and the
    // connection drops after the answer's headers arrived
    for (const post of [
      async () => {
        throw new TypeError('Failed to fetch')
      },
      async () => new Response('Bad gateway', { status: 502 }),
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new TypeError('terminated')
          },
        }) as unknown as Response,
    ]) {
      showToast.mockClear()
      vi.stubGlobal('fetch', vi.fn(post))
      expect(await P.addAttachment('task-1', file())).toBeNull()
      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        `Couldn't upload "notes.txt". ${LOST}`,
        'error',
      )
      expect(await P.setAvatar(snap.profiles[0].id, picture, null)).toBe(LOST)
    }
  })

  it("cancels the demo's reservation when its POST gets no answer, and no other upload's", async () => {
    const demo = (id: string) => `https://demo.example.test/demo-uploads/${id}?e=1&m=login&t=token`
    const picture = new File(['png bytes'], 'me.png', { type: 'image/png' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    answers['files:uploadUrl'] = () => Promise.resolve(demo('reservation-1'))
    answers['files:avatarUploadUrl'] = () => Promise.resolve(demo('reservation-2'))
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(sentWith('files:cancelDemoUpload')).toEqual({ id: 'reservation-1' })
    expect(await P.setAvatar(snap.profiles[0].id, picture, null)).toBe(LOST)
    expect(sentWith('files:cancelDemoUpload')).toEqual({ id: 'reservation-2' })
    // a refusal from the receiver, which released the reservation itself,
    // and an upload ticket outside the demo cancel nothing
    network.mutation.mockClear()
    receiverRefuses(BUDGET)
    expect(await P.addAttachment('task-1', file())).toBeNull()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    answers['files:uploadUrl'] = async () => ticketUrl
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(sentWith('files:cancelDemoUpload')).toBeUndefined()
    expect(sentWith('files:cancelAttachmentUpload')).toBeUndefined()
  })

  it("says the upload did not finish without waiting for the demo cancel's answer", async () => {
    const demo = (id: string) => `https://demo.example.test/demo-uploads/${id}?e=1&m=login&t=token`
    const picture = new File(['png bytes'], 'me.png', { type: 'image/png' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    answers['files:uploadUrl'] = () => Promise.resolve(demo('reservation-1'))
    answers['files:avatarUploadUrl'] = () => Promise.resolve(demo('reservation-2'))
    // a write sent on a dropped connection waits until the connection returns
    answers['files:cancelDemoUpload'] = () => new Promise(() => {})
    /* `p`'s value, or a failure once a second passes without one. */
    const soon = async <T>(p: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the upload waited for the cancel')), 1000)
      })
      try {
        return await Promise.race([p, late])
      } finally {
        clearTimeout(timer)
      }
    }
    expect(await soon(P.addAttachment('task-1', file()))).toBeNull()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      `Couldn't upload "notes.txt". ${LOST}`,
      'error',
    )
    expect(sentWith('files:cancelDemoUpload')).toEqual({ id: 'reservation-1' })
    // the picture control stops waiting at once too
    expect(await soon(P.setAvatar(snap.profiles[0].id, picture, null))).toBe(LOST)
    expect(sentWith('files:cancelDemoUpload')).toEqual({ id: 'reservation-2' })
  })

  describe('a discarded description image', () => {
    const image = new File(['image'], 'photo.webp', { type: 'image/webp' })
    const upload = (signal: AbortSignal) =>
      P.addAttachment('task-1', image, { inline: true, signal })
    const ticketArgs = () => ({ org_id: snap.orgs[0].id, issue_id: 'task-1', id: ticket })
    const reservations = [
      {
        kind: 'demo reservation',
        url: 'https://demo.example.test/demo-uploads/reservation-1',
        cancel: 'files:cancelDemoUpload',
        args: () => ({ id: 'reservation-1' }),
      },
      {
        kind: 'upload ticket',
        url: ticketUrl,
        cancel: 'files:cancelAttachmentUpload',
        args: ticketArgs,
      },
    ]

    it('requests no upload URL for canceled images, even while preparing the file', async () => {
      const controller = new AbortController()
      answers['files:uploadUrl'] = refuse('rule', BUDGET)
      const preparing = upload(controller.signal)
      controller.abort()
      expect(await preparing).toBeNull()
      expect(await upload(controller.signal)).toBeNull()
      expect(sentWith('files:uploadUrl')).toBeUndefined()
      expect(showToast).not.toHaveBeenCalled()
    })

    it.each(reservations)(
      'releases a late $kind without sending the file or waiting for cleanup',
      async ({ url, cancel, args }) => {
        const controller = new AbortController()
        answers['files:uploadUrl'] = async () => {
          controller.abort()
          return url
        }
        answers[cancel] = () => new Promise(() => {})
        const post = vi.fn(async () => Response.json({ error: BUDGET }, { status: 400 }))
        vi.stubGlobal('fetch', post)
        expect(await upload(controller.signal)).toBeNull()
        expect(post).not.toHaveBeenCalled()
        expect(sentWith(cancel)).toEqual(args())
        expect(showToast).not.toHaveBeenCalled()
      },
    )

    it.each(reservations)(
      'silently aborts the POST and tries to release the $kind even if cleanup fails',
      async ({ url, cancel, args }) => {
        const controller = new AbortController()
        answers['files:uploadUrl'] = async () => url
        answers[cancel] = refuse('forbidden', 'no write access to this project')
        const post = vi.fn(async (_url: string, init: RequestInit) => {
          controller.abort()
          init.signal?.throwIfAborted()
          return Response.json({ storageId: 'stored-1' })
        })
        vi.stubGlobal('fetch', post)
        expect(await upload(controller.signal)).toBeNull()
        expect(post).toHaveBeenCalledExactlyOnceWith(
          url,
          expect.objectContaining({ body: image, signal: controller.signal }),
        )
        expect(sentWith(cancel)).toEqual(args())
        expect(sentWith('files:attach')).toBeUndefined()
        expect(showToast).not.toHaveBeenCalled()
      },
    )

    it('releases the ticket when bytes finish uploading after cancellation', async () => {
      const controller = new AbortController()
      answers['files:uploadUrl'] = async () => ticketUrl
      const post = vi.fn(async () => {
        controller.abort()
        return Response.json({ storageId: 'stored-1' })
      })
      vi.stubGlobal('fetch', post)
      expect(await upload(controller.signal)).toBeNull()
      expect(post).toHaveBeenCalledOnce()
      expect(sentWith('files:cancelAttachmentUpload')).toEqual(ticketArgs())
      expect(sentWith('files:attach')).toBeUndefined()
      expect(showToast).not.toHaveBeenCalled()
    })

    it('returns a late attachment id for cleanup and stays silent on a late refusal', async () => {
      answers['files:uploadUrl'] = async () => ticketUrl
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ storageId: 'stored-1' })),
      )
      const accepted = new AbortController()
      answers['files:attach'] = async ({ id }) => {
        accepted.abort()
        return { attachment: { id } }
      }
      expect(await upload(accepted.signal)).toBe(ticket)
      expect(sentWith('files:attach')).toMatchObject({ id: ticket, inline: true })

      const refused = new AbortController()
      answers['files:attach'] = async () => {
        refused.abort()
        return { refused: { code: 'rule', message: 'a file must be smaller' } }
      }
      expect(await upload(refused.signal)).toBeNull()
      expect(sentWith('files:cancelAttachmentUpload')).toBeUndefined()
      expect(showToast).not.toHaveBeenCalled()
    })

    it('releases a ticket after a rejected attach only when the refusal is certain', async () => {
      answers['files:uploadUrl'] = async () => ticketUrl
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ storageId: 'stored-1' })),
      )
      const lost = new AbortController()
      answers['files:attach'] = async () => {
        lost.abort()
        throw new TypeError('Lost connection')
      }
      expect(await upload(lost.signal)).toBeNull()
      expect(sentWith('files:cancelAttachmentUpload')).toBeUndefined()

      const refused = new AbortController()
      answers['files:attach'] = async () => {
        refused.abort()
        throw new ConvexError({ code: 'forbidden', message: 'no write access' })
      }
      expect(await upload(refused.signal)).toBeNull()
      expect(sentWith('files:cancelAttachmentUpload')).toEqual(ticketArgs())
      expect(showToast).not.toHaveBeenCalled()
    })
  })

  it('declares a picture’s size and answers the sentence its upload URL refused', async () => {
    answers['files:avatarUploadUrl'] = () => Promise.resolve('https://upload.example.test/a')
    receiverRefuses(BUDGET)
    const picture = new File(['png bytes'], 'me.png', { type: 'image/png' })
    const profile = snap.profiles[0].id
    expect(await P.setAvatar(profile, picture, null)).toBe(
      `${BUDGET.charAt(0).toUpperCase()}${BUDGET.slice(1)}`,
    )
    expect(sentWith('files:avatarUploadUrl')).toEqual({ profile_id: profile, size: 9 })
  })

  it('declares a background’s size, and toasts the sentence and cancels its ticket when the receiver refuses it', async () => {
    answers['appearance:createUpload'] = () =>
      Promise.resolve({
        ticket_id: 'ticket-1',
        upload_url: 'https://upload.example.test/b',
        expires_at: 0,
      })
    receiverRefuses({
      code: 'bad_request',
      message: 'The file is larger than its upload said. Choose it again.',
    })
    const image = new File(['jpeg bytes'], 'Lake.jpg', { type: 'image/jpeg' })
    await expect(P.uploadAppearanceImage(image, new AbortController().signal)).rejects.toThrow(
      'The file is larger than its upload said. Choose it again.',
    )
    expect(sentWith('appearance:createUpload')).toEqual({ name: 'Lake.jpg', size: 10 })
    expect(sentWith('appearance:cancelUpload')).toEqual({ ticket_id: 'ticket-1' })
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'The file is larger than its upload said. Choose it again.',
      'error',
    )
  })

  it('quotes the size refusal that attach returns as a sentence', async () => {
    answers['files:uploadUrl'] = () => Promise.resolve('https://upload.example.test/u')
    answers['files:attach'] = () =>
      Promise.resolve({
        refused: {
          code: 'bad_request',
          message: 'attachment exceeds the organization limit of 1 MiB',
        },
      })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ storageId: 'storage-1' })),
    )
    expect(await P.addAttachment('task-1', file())).toBeNull()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Couldn\'t upload "notes.txt". Attachment exceeds the organization limit of 1 MiB.',
      'error',
    )
  })
})
