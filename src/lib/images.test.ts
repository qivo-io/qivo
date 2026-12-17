import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  avatarImage,
  COMPRESSIBLE,
  fitWithin,
  hasApngMarker,
  MAX_EDGE,
  MIN_BYTES,
  shouldCompress,
  webpName,
} from './images'

const SIG = [137, 80, 78, 71, 13, 10, 26, 10]
/** A PNG head: signature then the named chunk types in order. */
const png = (...chunks: string[]): Uint8Array => {
  const out: number[] = [...SIG]
  for (const c of chunks) {
    out.push(0, 0, 0, 0) // length placeholder — hasApngMarker only reads types
    for (const ch of c) out.push(ch.charCodeAt(0))
  }
  return new Uint8Array(out)
}

const BIG = MIN_BYTES + 1

describe('avatarImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const photo = (size: number) =>
    new File([new Uint8Array(size)], 'portrait.jpg', { type: 'image/jpeg' })

  function canvas(output: Blob | null) {
    const drawImage = vi.fn()
    const element = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (receive: BlobCallback) => receive(output),
    }
    vi.stubGlobal('document', { createElement: () => element })
    return { element, drawImage }
  }

  it('uses the PNG a browser supplies in place of WebP even when resizing adds bytes', async () => {
    const bitmap = { width: 512, height: 320 }
    vi.stubGlobal('createImageBitmap', async () => bitmap)
    const { element, drawImage } = canvas(new Blob([new Uint8Array(24000)], { type: 'image/png' }))
    const picture = await avatarImage(photo(16000))
    expect(picture).toMatchObject({ name: 'portrait.png', type: 'image/png', size: 24000 })
    expect([element.width, element.height]).toEqual([256, 160])
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 256, 160)
  })

  it('uses a smaller JPEG only for opaque pictures when the browser substitutes PNG for WebP', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 512, height: 512 }))
    const alpha = new Uint8ClampedArray(256 * 256 * 4).fill(255)
    const element = {
      getContext: () => ({ drawImage: vi.fn(), getImageData: () => ({ data: alpha }) }),
      toBlob: (receive: BlobCallback, type: string) => {
        const jpeg = type === 'image/jpeg'
        receive(
          new Blob([new Uint8Array(jpeg ? 12000 : 120000)], { type: jpeg ? type : 'image/png' }),
        )
      },
    }
    vi.stubGlobal('document', { createElement: () => element })
    const file = new File([new Uint8Array(90000)], 'portrait.png', { type: 'image/png' })
    expect(await avatarImage(file)).toMatchObject({
      name: 'portrait.jpg',
      type: 'image/jpeg',
      size: 12000,
    })
    alpha[alpha.length - 1] = 128
    expect(await avatarImage(file)).toMatchObject({
      name: 'portrait.png',
      type: 'image/png',
      size: 120000,
    })
  })

  it('keeps only originals within both display limits when encoding fails', async () => {
    const bitmap = { width: 256, height: 256 }
    vi.stubGlobal('createImageBitmap', async () => bitmap)
    canvas(null)
    const original = photo(256 * 1024)
    expect(await avatarImage(original)).toBe(original)
    expect(await avatarImage(photo(256 * 1024 + 1))).toBeNull()
    bitmap.height = 257
    expect(await avatarImage(photo(16000))).toBeNull()
  })

  it('only uses freshly encoded pixels for an agent, even for small files with metadata', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 96, height: 80 }))
    const original = photo(1000)
    canvas(new Blob([new Uint8Array(1200)], { type: 'image/webp' }))
    expect(await avatarImage(original, { stripMetadata: true })).toMatchObject({
      type: 'image/webp',
      size: 1200,
    })
    canvas(null)
    expect(await avatarImage(original, { stripMetadata: true })).toBeNull()
  })

  it('fits a transparent agent picture when the browser’s full-size PNG exceeds 256 KiB', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256 }))
    const element = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray([10, 30, 60, 128]) }),
      }),
      toBlob: (receive: BlobCallback, type: string) => {
        const bytes = 4 * element.width * element.height + 512
        receive(
          new Blob([new Uint8Array(bytes)], { type: type === 'image/jpeg' ? type : 'image/png' }),
        )
      },
    }
    vi.stubGlobal('document', { createElement: () => element })
    const original = new File([new Uint8Array(245000)], 'icon.png', { type: 'image/png' })
    const picture = await avatarImage(original, { stripMetadata: true })
    expect(picture?.type).toBe('image/png')
    expect(picture).not.toBe(original)
    expect(picture?.size).toBeLessThanOrEqual(256 * 1024)
  })

  it('refuses a resized picture that still exceeds the byte limit', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 512, height: 512 }))
    canvas(new Blob([new Uint8Array(256 * 1024 + 1)], { type: 'image/png' }))
    expect(await avatarImage(photo(16000))).toBeNull()
  })
})

describe('shouldCompress', () => {
  it('takes the two lossy-worthwhile raster types', () => {
    expect(shouldCompress('image/png', BIG)).toBe(true)
    expect(shouldCompress('image/jpeg', BIG)).toBe(true)
  })

  it('leaves animation, vectors and already-compressed codecs alone', () => {
    // a canvas round-trip would flatten a GIF to its first frame
    expect(shouldCompress('image/gif', BIG)).toBe(false)
    // rasterising a vector makes it bigger AND unscalable
    expect(shouldCompress('image/svg+xml', BIG)).toBe(false)
    expect(shouldCompress('image/webp', BIG)).toBe(false)
    expect(shouldCompress('image/avif', BIG)).toBe(false)
  })

  it('leaves every non-image alone', () => {
    expect(shouldCompress('application/pdf', BIG)).toBe(false)
    expect(shouldCompress('text/markdown', BIG)).toBe(false)
    expect(shouldCompress('text/html', BIG)).toBe(false)
    expect(shouldCompress('application/octet-stream', BIG)).toBe(false)
  })

  it('survives a missing or dressed-up mime type', () => {
    expect(shouldCompress('', BIG)).toBe(false)
    expect(shouldCompress(null, BIG)).toBe(false)
    expect(shouldCompress(undefined, BIG)).toBe(false)
    expect(shouldCompress('IMAGE/PNG', BIG)).toBe(true)
    expect(shouldCompress('image/jpeg; charset=binary', BIG)).toBe(true)
  })

  it('skips small images — the ones most likely to re-encode bigger', () => {
    expect(shouldCompress('image/png', MIN_BYTES - 1)).toBe(false)
    expect(shouldCompress('image/png', MIN_BYTES)).toBe(true)
    expect(shouldCompress('image/png', 0)).toBe(false)
  })

  it('output type is not itself compressible — the idempotence the callers rely on', () => {
    expect((COMPRESSIBLE as readonly string[]).includes('image/webp')).toBe(false)
  })
})

describe('hasApngMarker', () => {
  it('spots an animated PNG — acTL before the first IDAT', () => {
    expect(hasApngMarker(png('IHDR', 'acTL', 'fcTL', 'IDAT'))).toBe(true)
  })

  it('leaves a still PNG alone', () => {
    expect(hasApngMarker(png('IHDR', 'IDAT', 'IEND'))).toBe(false)
    expect(hasApngMarker(png('IHDR', 'pHYs', 'IDAT'))).toBe(false)
  })

  it('does not treat the bytes "acTL" INSIDE pixel data as an animation', () => {
    // acTL is only meaningful before the first IDAT; after it, it is payload
    expect(hasApngMarker(png('IHDR', 'IDAT', 'acTL'))).toBe(false)
  })

  it('copes with a truncated head', () => {
    expect(hasApngMarker(new Uint8Array(SIG))).toBe(false)
    expect(hasApngMarker(new Uint8Array(0))).toBe(false)
  })

  it('never matches inside the signature itself', () => {
    expect(hasApngMarker(new Uint8Array([...SIG, ...SIG]))).toBe(false)
  })
})

describe('fitWithin', () => {
  it('leaves anything inside the box untouched', () => {
    expect(fitWithin(1920, 1080)).toEqual({ w: 1920, h: 1080 })
    expect(fitWithin(MAX_EDGE, 100)).toEqual({ w: MAX_EDGE, h: 100 })
  })

  it('scales the long edge down and keeps the aspect ratio', () => {
    expect(fitWithin(8192, 4096)).toEqual({ w: 4096, h: 2048 })
    expect(fitWithin(4096, 8192)).toEqual({ w: 2048, h: 4096 })
  })

  it('never rounds an edge away to nothing', () => {
    const r = fitWithin(100000, 3, 4096)
    expect(r.w).toBe(4096)
    expect(r.h).toBeGreaterThanOrEqual(1)
  })

  it('refuses to invent dimensions for a broken decode', () => {
    expect(fitWithin(0, 0)).toEqual({ w: 0, h: 0 })
    expect(fitWithin(-5, 10)).toEqual({ w: 0, h: 0 })
    expect(fitWithin(NaN, 10)).toEqual({ w: 0, h: 0 })
  })
})

describe('webpName', () => {
  it('swaps the extension rather than appending one', () => {
    expect(webpName('shot.png')).toBe('shot.webp')
    expect(webpName('photo.JPEG')).toBe('photo.webp')
    expect(webpName('pasted-image-2026-08-02-15-04-11.png')).toBe(
      'pasted-image-2026-08-02-15-04-11.webp',
    )
  })

  it('keeps dots that are part of the name', () => {
    expect(webpName('v1.2.3-diagram.png')).toBe('v1.2.3-diagram.webp')
  })

  it('copes with no extension and with nothing at all', () => {
    expect(webpName('screenshot')).toBe('screenshot.webp')
    expect(webpName('')).toBe('image.webp')
  })

  it("keeps the name within the server's 255 characters, counted as UTF-16 units", () => {
    const stem = `${'é'.repeat(250)}😀`
    expect(webpName(`${stem}.png`)).toBe(`${'é'.repeat(250)}.webp`)
    expect(webpName(`${'a'.repeat(251)}.png`)).toHaveLength(255)
    // an emoji is two units and is never split
    expect(webpName(`${'a'.repeat(249)}😀😀.png`)).toBe(`${'a'.repeat(249)}.webp`)
    expect(webpName(`${'😀'.repeat(200)}.png`)).toBe(`${'😀'.repeat(125)}.webp`)
    expect(webpName(`${'a'.repeat(300)}`)).toBe(`${'a'.repeat(250)}.webp`)
    expect(webpName(`${'a'.repeat(250)}.jpeg`)).toBe(`${'a'.repeat(250)}.webp`)
  })
})
