// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { plannerFixture } from '../../store/plannerFixture.setup'
import type { PictureEdit } from './AgentPicture'

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../../lib/convex', async () => ({
  convex: network,
  live: (await import('../../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }) },
  signOut: vi.fn(),
}))

const agent = {
  id: 'atlas',
  label: 'Atlas',
  initials: 'AT',
  avatar: null,
  portrait: 2,
  picture_version: 'opening-version',
}
const reload = vi.fn(async () => {})
let root: Root
let org: string
let pictures: typeof import('./AgentPicture')

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  const snap = plannerFixture()
  org = snap.orgs[0].id
  network.onUpdate.mockImplementation((_ref, _args, next) => {
    next(structuredClone(snap))
    return () => {}
  })
  network.mutation.mockResolvedValue(null)
  await (await import('../../store/planner')).initStore()
  pictures = await import('./AgentPicture')
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function Picker({
  readOnly,
  picture,
  fallback,
}: {
  readOnly: boolean
  picture: PictureEdit['agent']
  fallback?: () => HTMLElement | null
}) {
  const [edit, setEdit] = useState<PictureEdit>()
  return (
    <>
      <pictures.AgentPictureButton
        agent={picture}
        readOnly={readOnly}
        fallback={fallback}
        open={!!edit}
        onOpen={setEdit}
      />
      {edit && (
        <pictures.AgentPictureDialog
          {...edit}
          access={{ state: readOnly ? 'readOnly' : 'writable' }}
          reload={reload}
          onClose={() => setEdit(undefined)}
        />
      )}
    </>
  )
}

async function show(
  readOnly = false,
  picture: PictureEdit['agent'] = agent,
  fallback?: () => HTMLElement | null,
) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <Picker picture={picture} readOnly={readOnly} fallback={fallback} />
      </TooltipProvider>,
    )
  })
}

const trigger = 'Change Atlas’s picture'
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const preview = () => dialog()?.querySelector('img')?.getAttribute('src')
const writes = () =>
  network.mutation.mock.calls
    .map(([ref, args]) => [getFunctionName(ref), args] as const)
    .filter(([name]) => name.startsWith('files:'))
function button(name: string) {
  const found = [...document.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  )
  if (!found) throw new Error(`Missing button ${name}`)
  return found
}
const press = async (name: string) => act(async () => button(name).click())

it('offers the active robots in order and keeps the selected ID through a refused save and retry', async () => {
  await show()
  await press(trigger)
  const choices = dialog()!.querySelectorAll('button[aria-label^="Choose "] img')
  const ids = '01 02 03 04 05 07 08 11 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30'
  expect(Array.from(choices, (img) => img.getAttribute('src'))).toEqual(
    ids.split(' ').map((id) => `/agent-portraits/${id}.webp`),
  )
  expect(button('Choose Blossom').getAttribute('aria-pressed')).toBe('true')
  expect(button('Save').disabled).toBe(true)
  await press('Choose Cove')
  await show(false, { ...agent, picture_version: 'restored-version' })
  expect(preview()).toBe('/agent-portraits/30.webp')
  expect(dialog()?.querySelector('img')?.alt).toBe('Cove')
  expect(button(trigger).querySelector('img')?.getAttribute('src')).toBe('/agent-portraits/02.webp')
  expect(writes()).toEqual([])

  let refuse!: (reason: Error) => void
  network.mutation.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      refuse = reject
    }),
  )
  await act(async () => button('Save').focus())
  await press('Save')
  expect(dialog()?.contains(document.activeElement)).toBe(true)
  expect(document.activeElement?.matches(':disabled')).toBe(false)
  const change = [
    'files:setAgentPicture',
    { org_id: org, agent_id: 'atlas', expected_version: 'opening-version', picture: 30 },
  ]
  expect(writes()).toEqual([change])
  await press('Cancel')
  await press('Choose Gizmo')
  expect(preview()).toBe('/agent-portraits/30.webp')
  await act(async () => refuse(new ConvexError({ code: 'rule', message: 'try again.' })))
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('Try again.')
  expect(button('Choose Cove').getAttribute('aria-pressed')).toBe('true')
  expect(reload).not.toHaveBeenCalled()
  await press('Save')
  expect(writes()).toEqual([change, change])
  expect(reload).toHaveBeenCalledOnce()
  expect(dialog()).toBeNull()
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement).toBe(button(trigger)))
  })
})

it('focuses Retry if reloading after a save replaces the agent list with an error', async () => {
  const retry = document.createElement('button')
  retry.textContent = 'Retry'
  reload.mockImplementationOnce(async () => {
    root.render(null)
    document.body.append(retry)
  })
  await show(false, agent, () => retry)
  await press(trigger)
  await press('Choose Orbit')
  await press('Save')
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement).toBe(retry))
  })
})

it('discards a cancelled choice and resets an upload to the assigned default on save', async () => {
  await show(false, { ...agent, avatar: 'previous-image', portrait: null, default_portrait: 24 })
  await press(trigger)
  await press('Choose Orbit')
  await press('Cancel')
  await press(trigger)
  expect(dialog()?.querySelector('[aria-pressed="true"]')).toBeNull()
  expect(button('Save').disabled).toBe(true)
  await press('Use default')
  expect(preview()).toBe('/agent-portraits/24.webp')
  expect(button('Choose Sage').getAttribute('aria-pressed')).toBe('true')
  await press('Save')
  expect(writes()).toEqual([
    [
      'files:setAgentPicture',
      { org_id: org, agent_id: 'atlas', expected_version: 'opening-version', picture: null },
    ],
  ])
})

it('shows initials instead of an unrelated robot until a saved upload is available', async () => {
  await show(false, { ...agent, avatar: 'saved-image', portrait: null })
  expect(button(trigger).textContent).toBe('AT')
  expect(button(trigger).querySelector('img')).toBeNull()
  await press(trigger)
  expect(dialog()?.querySelector('[aria-label="Current picture unavailable"]')?.textContent).toBe(
    'AT',
  )
  expect(dialog()?.querySelector('[aria-pressed="true"]')).toBeNull()
  await press('Choose Orbit')
  expect(preview()).toBe('/agent-portraits/03.webp')
})

it('tries a failed portrait again after the owner has used another picture', async () => {
  const picture = () => button(trigger).querySelector('img')
  await show()
  await act(async () => picture()?.dispatchEvent(new Event('error')))
  expect(button(trigger).textContent).toBe('AT')
  await show(false, { ...agent, portrait: 3 })
  expect(picture()?.getAttribute('src')).toBe('/agent-portraits/03.webp')
  await act(async () => picture()?.dispatchEvent(new Event('load')))
  await show()
  expect(picture()?.getAttribute('src')).toBe('/agent-portraits/02.webp')
})

async function pickFile(file: File) {
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
}

function previewUrls() {
  const create = vi.fn((_file: Blob | MediaSource) => 'blob:preview')
  const revoke = vi.fn()
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = revoke
    },
  )
  return { create, revoke }
}

it('blocks unsupported files and only uploads the previewed still on save', async () => {
  const { create, revoke } = previewUrls()
  const upload = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ storageId: 'new-image' }),
  )
  vi.stubGlobal('fetch', upload)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 96, height: 96 }))
  const encoded = new Blob(['fresh pixels'], { type: 'image/webp' })
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { drawImage: vi.fn() }
      }
      async convertToBlob() {
        return encoded
      }
    },
  )
  await show()
  await press(trigger)
  await pickFile(new File(['hello'], 'notes.txt', { type: 'text/plain' }))
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('PNG, JPEG, WebP or GIF')
  expect(button('Save').disabled).toBe(true)
  await pickFile(new File(['animation'], 'atlas.gif', { type: 'image/gif' }))
  const still = create.mock.calls[0][0]
  expect(still).toMatchObject({ type: encoded.type, size: encoded.size })
  expect(preview()).toBe('blob:preview')
  expect(dialog()?.querySelector('img')?.alt).toBe('Upload preview')
  expect(dialog()?.querySelector('[aria-pressed="true"]')).toBeNull()
  expect(upload).not.toHaveBeenCalled()
  expect(button('Save').disabled).toBe(true)
  await act(async () => dialog()?.querySelector('img')?.dispatchEvent(new Event('load')))
  network.mutation.mockResolvedValueOnce('https://files.test/upload')
  await press('Save')
  expect(upload.mock.calls[0][1].body).toBe(still)
  expect(upload).toHaveBeenCalledWith(
    'https://files.test/upload',
    expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({ type: encoded.type, size: encoded.size }),
    }),
  )
  expect(writes()).toEqual([
    ['files:avatarUploadUrl', { profile_id: 'atlas', agent_org_id: org, size: encoded.size }],
    [
      'files:setAgentPicture',
      { org_id: org, agent_id: 'atlas', expected_version: 'opening-version', picture: 'new-image' },
    ],
  ])
  expect(revoke).toHaveBeenCalledWith('blob:preview')
})

it('reports failed preparation before saving and ignores a late failure after choosing a robot', async () => {
  const { create } = previewUrls()
  let fail!: (reason: Error) => void
  const pending = new Promise((_resolve, reject) => {
    fail = reject
  })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn().mockRejectedValueOnce(new Error('Invalid image')).mockReturnValueOnce(pending),
  )
  await show()
  await press(trigger)
  const broken = new File(['bad'], 'broken.png', { type: 'image/png' })
  await pickFile(broken)
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('picture')
  expect(button('Save').disabled).toBe(true)
  await pickFile(broken)
  expect(button('Save').disabled).toBe(true)
  await press('Choose Orbit')
  await act(async () => fail(new Error('Invalid image')))
  expect(dialog()?.querySelector('[role="alert"]')).toBeNull()
  expect(preview()).toBe('/agent-portraits/03.webp')
  expect(create).not.toHaveBeenCalled()
  await press('Save')
  expect(writes()).toEqual([
    [
      'files:setAgentPicture',
      { org_id: org, agent_id: 'atlas', expected_version: 'opening-version', picture: 3 },
    ],
  ])
})

it('prevents opening or saving while read-only, including an access change mid-edit', async () => {
  await show(true)
  const picture = document.querySelector<HTMLImageElement>('img[alt="Atlas"]')
  expect(picture?.getAttribute('src')).toBe('/agent-portraits/02.webp')
  expect(picture?.closest('button')).toBeNull()
  await act(async () => picture?.click())
  expect(dialog()).toBeNull()
  await show()
  await press(trigger)
  await press('Choose Orbit')
  await show(true)
  await press('Save')
  expect(writes()).toEqual([])
  expect(dialog()?.textContent).toContain('Editing is paused')
  await show()
  await press('Save')
  expect(writes()).toEqual([
    [
      'files:setAgentPicture',
      { org_id: org, agent_id: 'atlas', expected_version: 'opening-version', picture: 3 },
    ],
  ])
})
