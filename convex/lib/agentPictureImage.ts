'use node'

import { crc32 } from 'node:zlib'
import { ConvexError } from 'convex/values'
import sharp from 'sharp'
import { badRequest } from './functions'
import { LIMITS } from './limits'
import { stillImageDimensions } from './panoramaImage'

const maxBytes = LIMITS.agentPictureSize.max * 1024
const maxEdge = LIMITS.agentPictureEdge.max
const invalidPicture = () =>
  badRequest('send a valid still PNG, JPEG or WebP picture matching content_type')

function checkDimensions(width: number, height: number) {
  if (width < 1 || height < 1) throw invalidPicture()
  if (width > maxEdge || height > maxEdge) throw badRequest(LIMITS.agentPictureEdge.refusal)
}

function checkPngChunks(bytes: Buffer) {
  let offset = 8
  while (offset < bytes.length) {
    const end = offset + 8 + bytes.readUInt32BE(offset)
    const name = bytes.toString('latin1', offset + 4, offset + 8)
    if (name === 'fcTL' || name === 'fdAT') throw invalidPicture()
    if (crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw invalidPicture()
    offset = end + 4
  }
}

function checkJpegEnd(bytes: Buffer) {
  let offset = 2
  while (offset < bytes.length) {
    offset = bytes.indexOf(0xff, offset)
    if (offset < 0) break
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (marker === 0xd9) {
      if (offset === bytes.length) return
      break
    }
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const length = bytes.readUInt16BE(offset)
    if (length < 2) break
    offset += length
  }
  throw invalidPicture()
}

export async function agentPictureBlob(imageBase64: string, contentType: string): Promise<Blob> {
  if (/\s/.test(imageBase64))
    throw badRequest('send image_base64 on one line without spaces or line breaks')
  if (imageBase64.length > 4 * Math.ceil(maxBytes / 3))
    throw badRequest(LIMITS.agentPictureSize.refusal)
  const bytes = Buffer.from(imageBase64, 'base64')
  if (!bytes.length || bytes.toString('base64') !== imageBase64)
    throw badRequest('image_base64 must contain a picture encoded as standard base64')
  if (bytes.length > maxBytes) throw badRequest(LIMITS.agentPictureSize.refusal)

  try {
    const { width, height } = stillImageDimensions(bytes, contentType, checkDimensions)
    if (contentType === 'image/jpeg') checkJpegEnd(bytes)
    if (contentType === 'image/png') checkPngChunks(bytes)
    const image = sharp(bytes, { limitInputPixels: maxEdge ** 2, failOn: 'warning' })
    const header = await image.metadata()
    if (header.width !== width || header.height !== height) throw invalidPicture()
    image.autoOrient()
    if (contentType === 'image/jpeg') image.jpeg({ quality: 90 })
    if (contentType === 'image/webp') image.webp({ quality: 90 })
    const clean = await image.toBuffer()
    if (clean.length <= maxBytes) return new Blob([Uint8Array.from(clean)], { type: contentType })
    const smaller = await image.webp({ quality: 82 }).toBuffer()
    if (smaller.length > maxBytes) throw badRequest(LIMITS.agentPictureSize.refusal)
    return new Blob([Uint8Array.from(smaller)], { type: 'image/webp' })
  } catch (error) {
    if (error instanceof ConvexError) throw error
    throw invalidPicture()
  }
}
