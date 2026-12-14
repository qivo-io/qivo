import { describe, expect, it } from 'vitest'
import { pruneReleases } from './prune-releases.mjs'

const published = (id, day) => ({ id, draft: false, published_at: `2026-12-${day}T12:00:00Z` })
const recent = [11, 12, 13, 14, 15].map((day, index) => published(index + 1, day))

function cleanup(releases, change = {}) {
  const effects = []
  const github = async (path, method = 'GET') => {
    if (method !== 'GET') {
      effects.push(`${method} ${path}`)
      return null
    }
    const page = /^\/repos\/qivo-io\/qivo\/releases\?per_page=100&page=(\d+)$/.exec(path)
    if (page) {
      const start = (Number(page[1]) - 1) * 100
      return releases.slice(start, start + 100)
    }
    const current = releases.find(({ id }) => path === `/repos/qivo-io/qivo/releases/${id}`)
    if (!current) throw new Error(`Unexpected request ${path}`)
    return { ...current, ...change }
  }
  const pause = async (ms) => effects.push(`wait ${ms}`)
  return { run: () => pruneReleases(github, pause), effects }
}

describe('pruning GitHub releases', () => {
  it('keeps the latest five across all pages and favors higher IDs on ties', async () => {
    const drafts = Array.from({ length: 995 }, (_, index) => ({ id: index + 8, draft: true }))
    const { run, effects } = cleanup([
      ...recent,
      ...drafts,
      { ...published(6, 11), prerelease: true },
      published(7, 10),
    ])
    await expect(run()).resolves.toBe(2)
    expect(effects).toEqual([
      'DELETE /repos/qivo-io/qivo/releases/1',
      'wait 1000',
      'DELETE /repos/qivo-io/qivo/releases/7',
    ])
  })

  it('leaves five published releases and a draft alone', async () => {
    const { run, effects } = cleanup([...recent, { id: 6, draft: true }])
    await expect(run()).resolves.toBe(0)
    expect(effects).toEqual([])
  })

  it('rejects duplicate or malformed releases before any deletion', async () => {
    for (const invalid of [
      published(1, 16),
      published(-1, 16),
      { ...published(7, 16), draft: null },
      { ...published(7, 16), published_at: '2026-02-31T12:00:00Z' },
    ]) {
      const { run, effects } = cleanup([...recent, published(6, 10), invalid])
      await expect(run()).rejects.toThrow(/Duplicate release|Invalid release|Invalid publication/)
      expect(effects).toEqual([])
    }
  })

  it('stops if an older release became a draft or was republished before deletion', async () => {
    for (const change of [{ draft: true }, { published_at: '2026-12-16T12:00:00Z' }]) {
      const { run, effects } = cleanup([...recent, published(6, 10)], change)
      await expect(run()).rejects.toThrow(/Release 6 changed/)
      expect(effects).toEqual([])
    }
  })
})
