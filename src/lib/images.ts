import { LIMITS, PROFILE_PICTURE_EDGE, PROFILE_PICTURE_KIB } from '../../convex/lib/limits'

/* Re-encode large PNG/JPEG uploads to WebP only when the result is smaller.
   APNG, GIF and SVG pass through to preserve animation/vector content; other
   formats are untouched. Decode, canvas or codec failures keep the original.
   Preserve dimensions below MAX_EDGE so ordinary screenshots stay readable.
   Pure decisions are separate from browser encoding for hermetic tests. */

/** Types worth re-encoding. Order is irrelevant; membership is the contract. */
export const COMPRESSIBLE = ['image/png', 'image/jpeg'] as const

/** WebP quality. 0.82 is where UI screenshots stop shrinking usefully and
    start showing ringing around text. */
const WEBP_QUALITY = 0.82

/** Longest edge kept as-is. Beyond this a capture is a full-page or
    multi-monitor grab, where a resize wins more than it costs. */
export const MAX_EDGE = 4096

/** Below this, re-encoding is noise — and small PNGs are the ones most
    likely to come back bigger. */
export const MIN_BYTES = 16 * 1024

/** Does this file get re-encoded at all? Pure — the whole gate in one place.
    Note this is the MIME half only; PNG needs the APNG check below too. */
export function shouldCompress(type: string | null | undefined, size: number): boolean {
  const t = (type || '').toLowerCase().split(';')[0].trim()
  return (COMPRESSIBLE as readonly string[]).includes(t) && size >= MIN_BYTES
}

/** Offset of a PNG chunk type in the head of a file, or -1. Starts past the
    8-byte signature so the search cannot match it. */
function findChunk(bytes: Uint8Array, type: string, from = 8): number {
  const a = type.charCodeAt(0),
    b = type.charCodeAt(1),
    c = type.charCodeAt(2),
    d = type.charCodeAt(3)
  for (let i = from; i + 3 < bytes.length; i++) {
    if (bytes[i] === a && bytes[i + 1] === b && bytes[i + 2] === c && bytes[i + 3] === d) return i
  }
  return -1
}

/** APNG shares PNG's MIME type but must bypass canvas to preserve animation.
    Its required acTL chunk precedes the first IDAT; inspect that ordering. */
export function hasApngMarker(bytes: Uint8Array): boolean {
  const actl = findChunk(bytes, 'acTL')
  if (actl < 0) return false
  const idat = findChunk(bytes, 'IDAT')
  return idat < 0 || actl < idat
}

/** Target dimensions: identity below MAX_EDGE, else scaled to fit with the
    aspect ratio preserved. Pure. Never returns a zero edge. */
export function fitWithin(
  w: number,
  h: number,
  maxEdge: number = MAX_EDGE,
): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 }
  const longest = Math.max(w, h)
  if (longest <= maxEdge) return { w, h }
  const scale = maxEdge / longest
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) }
}

function encodedName(name: string, suffix: '.webp' | '.png' | '.jpg'): string {
  const stem = (name || 'image').replace(/\.[A-Za-z0-9]{1,5}$/, '') || 'image'
  const room = LIMITS.attachmentName.max - suffix.length
  let kept = ''
  for (const char of stem) {
    if (kept.length + char.length > room) break
    kept += char
  }
  return `${kept}${suffix}`
}

export function webpName(name: string): string {
  return encodedName(name, '.webp')
}

function drawCanvas(bitmap: CanvasImageSource, w: number, h: number) {
  let canvas: OffscreenCanvas | HTMLCanvasElement
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h)
  else {
    if (typeof document === 'undefined') return null
    canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bitmap, 0, 0, w, h)
  return { canvas, ctx }
}

type Format = 'image/webp' | 'image/png' | 'image/jpeg'

async function encodeCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, type: Format) {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality: WEBP_QUALITY })
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, WEBP_QUALITY)
  })
}

/* ---- profile pictures ------------------------------------------------- */

/** Types the picture picker accepts. WebP is here (unlike COMPRESSIBLE) because
    an avatar is re-encoded for its SIZE, not its codec, so one that arrives
    already-WebP still gets scaled down. */
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export const AVATAR_EDGE = PROFILE_PICTURE_EDGE
export const AVATAR_BYTES = PROFILE_PICTURE_KIB * 1024

function opaque(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  w: number,
  h: number,
) {
  try {
    const { data } = ctx.getImageData(0, 0, w, h)
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false
    return true
  } catch {
    return false
  }
}

async function fitAvatar(
  file: File,
  image: ImageBitmap | HTMLImageElement,
  stripMetadata: boolean,
): Promise<File | null> {
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height
  const { w, h } = fitWithin(width, height, AVATAR_EDGE)
  if (!w || !h) return null
  const original =
    !stripMetadata && w === width && h === height && file.size <= AVATAR_BYTES ? file : null
  let drawn: ReturnType<typeof drawCanvas>
  try {
    drawn = drawCanvas(image, w, h)
  } catch {
    return original
  }
  if (!drawn) return original
  let oversizedPng = false
  const encode = async (type: Format, canvas = drawn.canvas) => {
    const blob = await encodeCanvas(canvas, type).catch(() => null)
    if (!blob?.size) return null
    if (blob.size > AVATAR_BYTES) {
      if (blob.type === 'image/png') oversizedPng = true
      return null
    }
    return blob.type === type || blob.type === 'image/png' ? blob : null
  }
  let blob = await encode('image/webp')
  if (blob?.type !== 'image/webp' && opaque(drawn.ctx, w, h)) {
    const jpeg = await encode('image/jpeg')
    if (jpeg && (!blob || jpeg.size < blob.size)) blob = jpeg
  }
  if (!blob && !original && !oversizedPng) blob = await encode('image/png')
  if (!blob && !original && oversizedPng) {
    const smaller = fitWithin(w, h, Math.floor(AVATAR_EDGE * 0.95))
    if (smaller.w !== w || smaller.h !== h) {
      const reduced = drawCanvas(image, smaller.w, smaller.h)
      if (reduced) blob = await encode('image/png', reduced.canvas)
    }
  }
  if (!blob || (original && blob.size >= original.size)) return original
  const suffix = blob.type === 'image/png' ? '.png' : blob.type === 'image/jpeg' ? '.jpg' : '.webp'
  return new File([blob], encodedName(file.name, suffix), {
    type: blob.type,
    lastModified: file.lastModified,
  })
}

export async function avatarImage(
  file: File,
  { stripMetadata = false } = {},
): Promise<File | null> {
  if (!file) return file
  const type = (file.type || '').toLowerCase().split(';')[0].trim()
  if (!(AVATAR_TYPES as readonly string[]).includes(type)) return stripMetadata ? null : file
  let bitmap: ImageBitmap | null = null
  let url: string | undefined
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return await fitAvatar(file, bitmap, stripMetadata)
    }
    if (typeof CanvasRenderingContext2D === 'undefined')
      return !stripMetadata && file.size <= AVATAR_BYTES ? file : null
    const image = new Image()
    url = URL.createObjectURL(file)
    image.src = url
    await image.decode()
    return await fitAvatar(file, image, stripMetadata)
  } catch {
    return null
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close()
    if (url) URL.revokeObjectURL(url)
  }
}

/** Re-encode one file, or hand back exactly what came in. Safe to call more
    than once on the same file: the output is WebP, which is not compressible,
    so a second pass is a no-op. `addAttachment` compresses before checking
    the organization limit and uploading. */
export async function compressImage(file: File): Promise<File> {
  if (!file || !shouldCompress(file.type, file.size)) return file
  if (typeof createImageBitmap !== 'function') return file
  // APNG arrives as image/png and would come back as a still — 64 KB is far
  // past where acTL can legally sit (it precedes the first IDAT, and the
  // chunks before it are tiny), so this reads a fraction of the file
  if (file.type.toLowerCase().startsWith('image/png')) {
    try {
      if (hasApngMarker(new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer()))) return file
    } catch {
      /* unreadable head: fall through, the encode guards itself */
    }
  }
  let bitmap: ImageBitmap | null = null
  try {
    // from-image so a phone JPEG's EXIF rotation is baked in rather than lost
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const { w, h } = fitWithin(bitmap.width, bitmap.height)
    if (!w || !h) return file
    const drawn = drawCanvas(bitmap, w, h)
    if (!drawn) return file
    const blob = await encodeCanvas(drawn.canvas, 'image/webp')
    // never hand back something bigger than what arrived
    if (blob?.type !== 'image/webp' || blob.size >= file.size) return file
    return new File([blob], webpName(file.name), {
      type: 'image/webp',
      lastModified: file.lastModified,
    })
  } catch {
    return file
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close()
  }
}
