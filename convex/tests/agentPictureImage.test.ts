// @vitest-environment node
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { agentPictureBlob } from '../lib/agentPictureImage'
import { expectRefusal } from './helpers.setup'

const pixels = (width = 1, height = 1) =>
  sharp({ create: { width, height, channels: 3, background: '#126ac0' } })

function withChunk(png: Buffer, name: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(name, 4)
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
}

function paddedPng(png: Buffer, size: number) {
  const text = Buffer.alloc(size - png.length - 12, 'a')
  text.write('Comment\0')
  return withChunk(png, 'tEXt', text).toString('base64')
}

it.each(['jpeg', 'png', 'webp'] as const)(
  'keeps the %s picture upright at the edge limit without sharing camera metadata',
  async (format) => {
    const bytes = await pixels(256, 1)
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Artist: 'Private camera owner' } })
      .toFormat(format)
      .toBuffer()
    expect((await sharp(bytes).metadata()).orientation).toBe(6)
    const picture = await agentPictureBlob(bytes.toString('base64'), `image/${format}`)
    expect(picture.type).toBe(`image/${format}`)
    const result = sharp(await picture.arrayBuffer())
    const metadata = await result.metadata()
    expect(metadata.exif).toBeUndefined()
    expect([metadata.width, metadata.height]).toEqual([1, 256])
    const [red, green, blue] = await result.raw().toBuffer()
    expect(red).toBeLessThan(40)
    expect(green).toBeGreaterThan(85)
    expect(blue).toBeGreaterThan(170)
  },
)

it('allows exactly 256 KiB, drops the embedded comment and refuses one more byte', async () => {
  const png = await pixels(256, 256).png().toBuffer()
  const upload = (size: number) => agentPictureBlob(paddedPng(png, size), 'image/png')
  const picture = await upload(262_144)
  expect(picture.size).toBeLessThan(262_144)
  expect(Buffer.from(await picture.arrayBuffer()).includes('Comment')).toBe(false)
  expect(await sharp(await picture.arrayBuffer()).metadata()).toMatchObject({
    width: 256,
    height: 256,
  })
  await expectRefusal(upload(262_145), 'bad_request', /256 KiB/)
})

it('explains a wrapped base64 upload even when the line breaks push it over the limit', async () => {
  const wrapped = paddedPng(await pixels().png().toBuffer(), 262_144).replace(/.{76}/g, '$&\n')
  await expectRefusal(agentPictureBlob(wrapped, 'image/png'), 'bad_request', /one line/)
})

it('rejects empty or noncanonical base64, including nonzero unused bits', async () => {
  const encoded = paddedPng(await pixels().png().toBuffer(), 256)
  const badBits = encoded.replace(/g==$/, 'h==')
  for (const input of ['', '!', `${encoded}\n`, encoded.slice(0, -2), badBits]) {
    await expectRefusal(agentPictureBlob(input, 'image/png'), 'bad_request', /base64/)
  }
})

it('refuses either edge over 256 pixels even when the total pixel count fits', async () => {
  for (const [width, height] of [
    [257, 1],
    [1, 257],
  ]) {
    const jpeg = await pixels(width, height).jpeg().toBuffer()
    const upload = agentPictureBlob(jpeg.toString('base64'), 'image/jpeg')
    await expectRefusal(upload, 'bad_request', /256 pixels/)
  }
})

it('refuses a mismatched media type and a correctly labelled unsupported image', async () => {
  const png = await pixels().png().toBuffer()
  const gif = await pixels().gif().toBuffer()
  await expectRefusal(agentPictureBlob(png.toString('base64'), 'image/jpeg'), 'bad_request')
  await expectRefusal(agentPictureBlob(gif.toString('base64'), 'image/gif'), 'bad_request')
})

it('refuses truncated files and corrupt compressed pixels behind a valid header', async () => {
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    const bytes = await pixels().toFormat(format).toBuffer()
    const truncated = bytes.subarray(0, -1).toString('base64')
    await expectRefusal(agentPictureBlob(truncated, `image/${format}`), 'bad_request')
  }
  const png = await pixels().png().toBuffer()
  const start = png.indexOf('IDAT')
  const end = start + 4 + png.readUInt32BE(start - 4)
  png.fill(0, start + 4, end)
  png.writeUInt32BE(crc32(png.subarray(start, end)), end)
  await expectRefusal(agentPictureBlob(png.toString('base64'), 'image/png'), 'bad_request')
})

it('refuses animation even when the first frame decodes as a still picture', async () => {
  const png = await pixels().png().toBuffer()
  const apng = withChunk(png, 'acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]))
  const webp = await sharp(Buffer.from([0, 0, 0, 255, 255, 255]), {
    raw: { width: 1, height: 2, pageHeight: 1, channels: 3 },
  })
    .webp()
    .toBuffer()
  await expectRefusal(agentPictureBlob(apng.toString('base64'), 'image/png'), 'bad_request')
  await expectRefusal(agentPictureBlob(webp.toString('base64'), 'image/webp'), 'bad_request')
})

it('refuses a second image after the end of a valid JPEG', async () => {
  const jpeg = await pixels().jpeg().toBuffer()
  const joined = Buffer.concat([jpeg, jpeg])
  await expectRefusal(agentPictureBlob(joined.toString('base64'), 'image/jpeg'), 'bad_request')
})

it('refuses a PNG with a bad checksum after the pixel data', async () => {
  const png = await pixels().png().toBuffer()
  png[png.length - 1] ^= 1
  await expectRefusal(agentPictureBlob(png.toString('base64'), 'image/png'), 'bad_request')
})
