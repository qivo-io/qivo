/* A cursor that an earlier release sealed must still open after an update
 * of @noble/ciphers, or every paged list open at the deploy, in the app, REST
 * and MCP, is refused its next page. The round trips of the other suites seal
 * and open with one version, so only a fixed ciphertext catches this. SEALED
 * was sealed with @noble/ciphers 2.4.0. Never re-seal it to get a pass: a
 * new ciphertext means the update breaks the cursors that callers hold. */
import { expect, it } from 'vitest'
import { openCursorText } from '../lib/archiveCursorSeal'

const g = globalThis as unknown as { process: { env: Record<string, string | undefined> } }
g.process.env.BETTER_AUTH_SECRET = 'archive-cursor-seal-test-secret'

const TEXT =
  '3:projects:9f2c4e1a7b3d5f60812a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d~1764583200000.5~k17f3a9q2m8x4c6v0b1n5h7j9d2e4r6~2026-12-01T10:00:00.000Z'
const SEALED =
  'f3d4a45e7f0331c27073e5778f2cd300bc5c6c46f8484ffe1e7a2284c9f5b3695490c5a5d07801332ebe0a452a3b478d3120fbefdae4ef7a643eee896f42a275bd8908286dfa0f9f9eea4b37400c24ba8666a6706464730b81d1ddbb77144e35c96035cf48456264ee1faeb50f449c537c8999cd52c87cd7eaf4b8254f160a3dc8b222cd118ab419bdfaa6c4406dbcb5ac5cd693812a2dc337c3df7ec57e95254f303904'

it('opens a cursor that an earlier release sealed', async () => {
  expect(await openCursorText(SEALED)).toBe(TEXT)
})
