// @vitest-environment jsdom
import { ConvexError } from 'convex/values'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  AppearanceContext,
  type BackgroundPreview,
  NO_PREVIEW,
  useAppearance,
} from '../lib/appearanceContext'
import type { AppearancePreferences } from '../store/planner'
import { AppearanceSettings } from './AppearanceSettings'

/* What Preferences › Appearance says for a custom background whose preview
   the demo's storage left no room for, what it toasts for a save and an
   upload, and that its previews come from the provider's preview, never a
   mint of its own. The page shows the account's appearance from the
   provider's context, answered here by a stand-in, and the store's save and
   upload are answered by hand. */

const store = vi.hoisted(() => ({
  deliver: null as ((value: AppearancePreferences) => void) | null,
  save: vi.fn(),
  hideBacklog: vi.fn(),
  hideDone: vi.fn(),
  upload: vi.fn(),
  mint: vi.fn(async () => null),
}))
vi.mock('../store/planner', () => ({
  P: {
    setAppearance: store.save,
    setRoadmapHideBacklog: store.hideBacklog,
    setRoadmapHideDone: store.hideDone,
    uploadAppearanceImage: store.upload,
    mintAppearanceImageUrl: store.mint,
  },
}))

/* The provider's context with `preview`, counting who asks for it. */
const context = vi.hoisted(() => ({
  preview: null as BackgroundPreview | null,
  asks: 0,
  retries: 0,
  dailyImage: null as ReturnType<typeof useAppearance>['dailyImage'],
}))
function Provider({ children }: { children: React.ReactNode }) {
  const base = useAppearance()
  const [preferences, setPreferences] = useState<AppearancePreferences | null>(null)
  useEffect(() => {
    store.deliver = setPreferences
  }, [])
  return (
    <AppearanceContext.Provider
      value={{
        ...base,
        preferences,
        preferencesState: preferences ? 'ok' : 'loading',
        preferencesCurrent: true,
        dailyImage: context.dailyImage,
        preview: context.preview ?? NO_PREVIEW,
        wantPreview: () => {
          context.asks++
          return () => {
            context.asks--
          }
        },
        retryPreview: () => {
          context.retries++
        },
      }}
    >
      {children}
    </AppearanceContext.Provider>
  )
}

const custom = (
  image: Partial<NonNullable<AppearancePreferences['custom_image']>>,
): AppearancePreferences => ({
  mode: 'dark',
  image_source: 'custom',
  roadmap_hide_backlog: true,
  roadmap_hide_done: true,
  collapse_code_blocks: true,
  custom_image: {
    id: 'image-1',
    name: 'Lake.jpg',
    mime: 'image/jpeg',
    width: 1920,
    height: 1080,
    byte_size: 3 * 1024 * 1024,
    uploaded_at: '2026-09-16T12:00:00.000Z',
    preview_ready: false,
    preview_version: null,
    preview_skipped: false,
    ...image,
  },
})

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  store.save.mockReset()
  store.hideBacklog.mockReset()
  store.hideDone.mockReset()
  store.upload.mockReset()
  store.mint.mockClear()
  window.showToast = vi.fn()
  context.preview = null
  context.asks = 0
  context.retries = 0
  context.dailyImage = null
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await draw()
})

const draw = () =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <Provider>
          <AppearanceSettings />
        </Provider>
      </TooltipProvider>,
    ),
  )

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // Settings never mints a URL of its own
  expect(store.mint).not.toHaveBeenCalled()
})

const deliver = (value: AppearancePreferences) => act(async () => store.deliver?.(value))
const previewText = () => container.querySelector('.aspect-video')?.textContent ?? ''
const uploadButton = () => container.querySelector<HTMLButtonElement>('[data-appearance-upload]')
const fileInput = () => container.querySelector<HTMLInputElement>('[data-appearance-file]')
const dropState = () =>
  container.querySelector('[data-appearance-drop]')?.getAttribute('data-appearance-drop')
/** Picks `file` in the upload's file dialog. */
async function choose(file: File) {
  const input = fileInput()
  if (!input) throw new Error('no upload')
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
/** Fires `type` on `target` for a drag of `files`, or of text from a page
    when `files` is null. Answers whether the page took the drag from the
    browser, and the drop effect the page left on it, `unset` when none. */
async function drag(
  target: Element | null,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  files: File[] | null,
  relatedTarget: Element | null = null,
) {
  if (!target) throw new Error(`nothing to fire ${type} on`)
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget })
  const dataTransfer = {
    types: files ? ['Files'] : ['text/plain'],
    files: files ?? [],
    dropEffect: 'unset',
  }
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  await act(async () => {
    target.dispatchEvent(event)
  })
  return { taken: event.defaultPrevented, effect: dataTransfer.dropEffect }
}
/** The browser's decoding of a picked image, which jsdom lacks. */
function decodesAs(width: number, height: number) {
  Object.assign(URL, { createObjectURL: () => 'blob:pick', revokeObjectURL: () => {} })
  Object.assign(HTMLImageElement.prototype, { decode: async () => {} })
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(width)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(height)
}
/** Holds the store's upload until the returned function answers it. */
function holdUpload() {
  let answer = () => {}
  store.upload.mockReturnValue(
    new Promise<void>((resolve) => {
      answer = resolve
    }),
  )
  return () => answer()
}
/** A still PNG of `width` × `height` that the page's header check takes. */
function png(width: number, height: number) {
  const bytes = new Uint8Array(45)
  const view = new DataView(bytes.buffer)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
  view.setUint32(8, 13)
  bytes.set([73, 72, 68, 82], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  // the IEND chunk after the IHDR's 13 bytes and its checksum
  view.setUint32(33, 0)
  bytes.set([73, 69, 78, 68], 37)
  return bytes
}

describe('Preferences › Appearance', () => {
  it("says the demo's full storage left no room for a preview yet, and that the background shows", async () => {
    await deliver(custom({ preview_skipped: true }))
    expect(previewText()).toBe(
      "No preview yet, because the demo's file storage is full. Qivo makes one once 1 MiB is free, and your background still shows.",
    )
    // a preview still on its way says so
    await deliver(custom({ preview_skipped: false }))
    expect(previewText()).toBe('Preparing preview…')
  })

  it('toasts a saved change, and leaves a refused one to the store, which toasts it', async () => {
    await deliver(custom({}))
    store.save.mockResolvedValue(null)
    const none = container.querySelector<HTMLInputElement>('[data-appearance-source="none"]')
    await act(async () => none?.click())
    expect(window.showToast).toHaveBeenCalledTimes(1)
    expect(window.showToast).toHaveBeenCalledWith('Appearance saved.')
    store.save.mockRejectedValue(
      new ConvexError({ code: 'rule', message: 'the demo stores at most 5 MiB of files in total' }),
    )
    await act(async () => none?.click())
    expect(store.save).toHaveBeenCalledTimes(2)
    expect(window.showToast).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('saves Hide Backlog in Roadmap independently of Done and restores it on refusal', async () => {
    const toggle = (status: string) =>
      container.querySelector<HTMLButtonElement>(
        `[role="switch"][aria-label="Hide ${status} in Roadmap"]`,
      )
    await deliver(custom({}))
    expect(toggle('Backlog')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => toggle('Backlog')?.click())
    expect(store.hideBacklog).toHaveBeenCalledWith(false)
    await deliver({ ...custom({}), roadmap_hide_backlog: false })
    expect(toggle('Backlog')?.getAttribute('aria-checked')).toBe('false')
    expect(toggle('Done')?.getAttribute('aria-checked')).toBe('true')
    store.hideBacklog.mockRejectedValueOnce(new Error('Save refused'))
    await act(async () => toggle('Backlog')?.click())
    expect(store.hideBacklog).toHaveBeenLastCalledWith(true)
    expect(toggle('Backlog')?.getAttribute('aria-checked')).toBe('false')
    expect(store.hideDone).not.toHaveBeenCalled()
    expect(window.showToast).toHaveBeenCalledTimes(1)
  })

  it("saves Hide Done in Roadmap's switch, which shows the account's value and the new one while it saves", async () => {
    const toggle = () =>
      container.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Hide Done in Roadmap"]',
      )
    await deliver(custom({}))
    expect(toggle()?.getAttribute('aria-checked')).toBe('true')
    let answer = () => {}
    store.hideDone.mockReturnValue(
      new Promise<void>((resolve) => {
        answer = resolve
      }),
    )
    await act(async () => toggle()?.click())
    expect(store.hideDone).toHaveBeenCalledWith(false)
    expect(toggle()?.getAttribute('aria-checked')).toBe('false')
    expect(toggle()?.disabled).toBe(false)
    expect(toggle()?.getAttribute('aria-disabled')).toBe('true')
    await act(async () => toggle()?.click())
    expect(store.hideDone).toHaveBeenCalledTimes(1)
    await deliver({ ...custom({}), roadmap_hide_done: false })
    await act(async () => answer())
    expect(window.showToast).toHaveBeenCalledWith('Appearance saved.')
    expect(toggle()?.getAttribute('aria-checked')).toBe('false')
    store.hideDone.mockResolvedValue(null)
    await act(async () => toggle()?.click())
    expect(store.hideDone).toHaveBeenLastCalledWith(true)
  })

  it('toasts a file its own check refuses, and sends nothing', async () => {
    await deliver(custom({}))
    await choose(new File([new Uint8Array([1, 2, 3, 4])], 'lake.jpg', { type: 'image/jpeg' }))
    expect(window.showToast).toHaveBeenCalledWith('The file is not a valid JPEG image.', 'error')
    expect(store.upload).not.toHaveBeenCalled()
  })

  it('names the upload button Choose, Uploading… and Replace, opens the file dialog from it and uploads the picked image', async () => {
    await deliver({
      mode: 'dark',
      image_source: 'custom',
      roadmap_hide_backlog: true,
      roadmap_hide_done: true,
      collapse_code_blocks: true,
      custom_image: null,
    })
    expect(uploadButton()?.textContent).toBe('Choose your image')
    // no file field shows, whose own text would say No file chosen
    expect(fileInput()?.hidden).toBe(true)
    let dialogs = 0
    fileInput()?.addEventListener('click', () => dialogs++)
    await act(async () => uploadButton()?.click())
    expect(dialogs).toBe(1)
    decodesAs(1920, 1080)
    const answer = holdUpload()
    const file = new File([png(1920, 1080)], 'lake.png', { type: 'image/png' })
    await choose(file)
    expect(store.upload).toHaveBeenCalledTimes(1)
    expect(store.upload.mock.calls[0]?.[0]).toBe(file)
    expect(uploadButton()?.textContent).toBe('Uploading…')
    expect(uploadButton()?.getAttribute('aria-busy')).toBe('true')
    expect(window.showToast).not.toHaveBeenCalled()
    await deliver(custom({}))
    await act(async () => answer())
    expect(window.showToast).toHaveBeenCalledWith('Custom image saved.')
    expect(uploadButton()?.textContent).toBe('Replace your image')
    expect(uploadButton()?.hasAttribute('aria-busy')).toBe(false)
  })

  it('uploads one file dropped on the custom image once, and leaves a drag without files to the browser', async () => {
    await deliver(custom({}))
    const preview = container.querySelector('.aspect-video')
    const text = { taken: false, effect: 'unset' }
    // text dragged from a page is no drop for this block
    expect(await drag(preview, 'dragover', null)).toEqual(text)
    expect(dropState()).toBe('idle')
    expect(await drag(preview, 'drop', null)).toEqual(text)
    const file = new File([png(1920, 1080)], 'lake.png', { type: 'image/png' })
    const second = new File([png(1920, 1080)], 'fjord.png', { type: 'image/png' })
    const offered = { taken: true, effect: 'copy' }
    expect(await drag(preview, 'dragover', [file])).toEqual(offered)
    expect(dropState()).toBe('over')
    // onto the buttons stays inside the block, out of it ends the target
    await drag(preview, 'dragleave', [file], uploadButton())
    expect(dropState()).toBe('over')
    await drag(uploadButton(), 'dragleave', [file], document.body)
    expect(dropState()).toBe('idle')
    // a release right after the pointer came in has had no dragover yet
    expect(await drag(uploadButton(), 'dragenter', [file])).toEqual(offered)
    expect(dropState()).toBe('over')
    // two images name no choice, so the saved one stays
    expect((await drag(uploadButton(), 'drop', [file, second])).taken).toBe(true)
    expect(dropState()).toBe('idle')
    expect(window.showToast).toHaveBeenCalledWith('Drop one image at a time.', 'error')
    expect(store.upload).not.toHaveBeenCalled()
    decodesAs(1920, 1080)
    const answer = holdUpload()
    expect((await drag(uploadButton(), 'drop', [file])).taken).toBe(true)
    expect(store.upload).toHaveBeenCalledTimes(1)
    expect(store.upload.mock.calls[0]?.[0]).toBe(file)
    // while it uploads the block refuses a drag, and a drop starts nothing
    expect(await drag(preview, 'dragover', [second])).toEqual({ taken: true, effect: 'none' })
    expect(dropState()).toBe('idle')
    expect((await drag(preview, 'drop', [second])).taken).toBe(true)
    await act(async () => answer())
    expect(store.upload).toHaveBeenCalledTimes(1)
    expect(window.showToast).toHaveBeenCalledWith('Custom image saved.')
  })

  it('refuses a file dropped beside the custom image, which the browser would open in the tab', async () => {
    await deliver(custom({}))
    const beside = container.querySelector('[data-appearance-source="daily"]')
    const file = new File([png(1920, 1080)], 'lake.png', { type: 'image/png' })
    const refused = { taken: true, effect: 'none' }
    expect(await drag(beside, 'dragenter', [file])).toEqual(refused)
    expect(await drag(beside, 'dragover', [file])).toEqual(refused)
    expect(dropState()).toBe('idle')
    expect((await drag(beside, 'drop', [file])).taken).toBe(true)
    expect(store.upload).not.toHaveBeenCalled()
    // text dragged to a field elsewhere on the page stays the browser's
    expect(await drag(beside, 'dragover', null)).toEqual({ taken: false, effect: 'unset' })
    // with no custom image block on the page, nothing is guarded
    await deliver({ ...custom({}), image_source: 'none' })
    expect(
      await drag(container.querySelector('[data-appearance-source="daily"]'), 'dragover', [file]),
    ).toEqual({
      taken: false,
      effect: 'unset',
    })
  })

  it('shows the custom preview the provider read for this image and version, and asks only while open', async () => {
    const ready = custom({ preview_ready: true, preview_version: 2 })
    context.preview = {
      status: 'ready',
      url: 'blob:preview-2',
      key: 'custom:image-1',
      previewVersion: '1',
    }
    await deliver(ready)
    expect(context.asks).toBeGreaterThan(0)
    // a preview of an older version is not this one's
    expect(container.querySelector('[data-appearance-preview]')).toBeNull()
    expect(previewText()).toBe('Loading preview…')
    context.preview = { ...context.preview, previewVersion: '2' }
    await draw()
    expect(container.querySelector('[data-appearance-preview]')?.getAttribute('src')).toBe(
      'blob:preview-2',
    )
    await act(async () => root.unmount())
    expect(context.asks).toBe(0)
    root = createRoot(container)
  })

  it('offers Reload preview when the preview is unavailable, which asks the provider again', async () => {
    context.preview = {
      status: 'unavailable',
      url: null,
      key: 'custom:image-1',
      previewVersion: '2',
    }
    await draw()
    await deliver(custom({ preview_ready: true, preview_version: 2 }))
    expect(previewText()).toBe('Preview unavailable.')
    const reload = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Reload preview',
    )
    await act(async () => reload?.click())
    expect(context.retries).toBe(1)
  })

  it('says the monthly preview loads while the provider waits for the image', async () => {
    context.preview = { status: 'loading', url: null, key: null, previewVersion: null }
    await draw()
    await deliver({
      mode: 'dark',
      image_source: 'daily',
      roadmap_hide_backlog: true,
      roadmap_hide_done: true,
      collapse_code_blocks: true,
      custom_image: null,
    })
    expect(previewText()).toBe('Loading preview…')
    // nothing asked for or nothing to show is no loading
    context.preview = { status: 'unavailable', url: null, key: null, previewVersion: null }
    await draw()
    expect(previewText()).toBe('Preview unavailable.')
  })

  it('shows the monthly preview from the provider and never the original image', async () => {
    context.dailyImage = {
      id: 'scene-1',
      image_url: 'https://storage.test/original.jpg',
      preview_url: null,
      title: 'Harbour',
      location: 'Gothenburg',
      creator: 'A. Photographer',
      filename: 'harbour.jpg',
      attribution: 'A. Photographer',
      source_url: 'https://example.com',
      license: 'CC BY',
      license_url: 'https://example.com/license',
    }
    context.preview = {
      status: 'unavailable',
      url: null,
      key: 'daily:scene-1',
      previewVersion: null,
    }
    await draw()
    await deliver({
      mode: 'dark',
      image_source: 'daily',
      roadmap_hide_backlog: true,
      roadmap_hide_done: true,
      collapse_code_blocks: true,
      custom_image: null,
    })
    expect(previewText()).toBe('Preview unavailable.')
    expect(container.querySelector('img')).toBeNull()
    context.preview = {
      status: 'ready',
      url: 'blob:canvas-scene-1',
      key: 'daily:scene-1',
      previewVersion: null,
    }
    await draw()
    const img = container.querySelector('[data-appearance-monthly-preview]')
    expect(img?.getAttribute('src')).toBe('blob:canvas-scene-1')
    expect(container.innerHTML).not.toContain('original.jpg')
  })
})
