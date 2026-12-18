import { describe, expect, it } from 'vitest'
import { pruneReleases } from './prune-releases.mjs'

const published = (id, day) => ({
  id,
  tag_name: `v1.0.${id}`,
  draft: false,
  published_at: `2026-12-${day}T12:00:00Z`,
})
const recent = [11, 12, 13, 14, 15].map((day, index) => published(index + 1, day))
const deployed = (id) => ({
  action: 'completed',
  workflow_run: {
    conclusion: 'success',
    head_branch: `v1.0.${id}`,
    created_at: '2026-12-16T12:00:00Z',
  },
})

function cleanup(releases, change = {}, duringPause = () => {}) {
  const effects = []
  const remaining = [...releases]
  const github = async (path, method = 'GET', _body, options) => {
    const index = remaining.findIndex((item) => path === `/repos/qivo-io/qivo/releases/${item.id}`)
    if (method !== 'GET') {
      effects.push(`${method} ${path}`)
      if (method === 'DELETE' && index !== -1) remaining.splice(index, 1)
      return null
    }
    const page = /^\/repos\/qivo-io\/qivo\/releases\?per_page=100&page=(\d+)$/.exec(path)
    if (page) {
      const start = (Number(page[1]) - 1) * 100
      return remaining.slice(start, start + 100)
    }
    const current = remaining[index]
    if (!current && options?.allowMissing) return null
    if (!current) throw new Error(`Unexpected request ${path}`)
    return { ...current, ...change }
  }
  const pause = async (ms) => {
    effects.push(`wait ${ms}`)
    duringPause(remaining)
  }
  return { run: (event = deployed(5)) => pruneReleases(github, event, pause), effects, remaining }
}

describe('pruning GitHub releases', () => {
  it('keeps five through release 6 when its cleanup runs again after release 7 fails', async () => {
    const { run, effects } = cleanup([...recent, published(6, 16), published(7, 17)])
    await run(deployed(6))
    expect(effects).toEqual(['DELETE /repos/qivo-io/qivo/releases/1'])
  })

  it.each([
    ['withdrawn', []],
    ['republished', [published(6, 18)]],
  ])('skips cleanup if the deployed release was %s', async (_change, trigger) => {
    const { run, effects } = cleanup([...recent, ...trigger, published(7, 17)])
    await expect(run(deployed(6))).resolves.toBe(0)
    expect(effects).toEqual([])
  })

  it.each([
    ['requested', null],
    ['completed', 'failure'],
  ])('ignores a production run with action %s and conclusion %s', async (action, conclusion) => {
    const { run, effects } = cleanup([...recent, published(6, 16)])
    const event = { action, workflow_run: { ...deployed(6).workflow_run, conclusion } }
    await expect(run(event)).resolves.toBe(0)
    expect(effects).toEqual([])
  })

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
      'DELETE /repos/qivo-io/qivo/releases/7',
      'wait 1000',
      'DELETE /repos/qivo-io/qivo/releases/1',
    ])
  })

  it('leaves five published releases and a draft alone', async () => {
    const { run, effects } = cleanup([...recent, { id: 6, draft: true }])
    await expect(run()).resolves.toBe(0)
    expect(effects).toEqual([])
  })

  it('rejects duplicate or malformed releases before any deletion', async () => {
    for (const [invalid, expected] of [
      [published(1, 16), /Duplicate release/],
      [published(-1, 16), /Invalid release/],
      [{ ...published(7, 16), draft: null }, /Invalid release/],
      [{ ...published(7, 16), published_at: '2026-02-31T12:00:00Z' }, /Invalid publication/],
    ]) {
      const { run, effects } = cleanup([...recent, published(6, 10), invalid])
      await expect(run()).rejects.toThrow(expected)
      expect(effects).toEqual([])
    }
  })

  it('keeps the new fifth release when the newest is withdrawn during cleanup', async () => {
    const releases = [published(7, 10), ...recent, published(6, 16)]
    const { run, remaining } = cleanup(releases, {}, (list) => {
      list.pop()
    })
    await expect(run(deployed(6))).resolves.toBe(1)
    expect(remaining).toEqual(recent)
  })

  it('excludes newer publications when rechecking the fifth release', async () => {
    const releases = [published(7, 10), ...recent, published(6, 16)]
    const { run, effects } = cleanup(releases, {}, (list) => {
      const withdrawn = list.findIndex((item) => item.id === 5)
      list.splice(withdrawn, 1, published(8, 17))
    })
    await run(deployed(6))
    expect(effects).toEqual(['DELETE /repos/qivo-io/qivo/releases/7', 'wait 1000'])
  })

  it('continues past an older release deleted by hand during cleanup', async () => {
    const releases = [published(8, '08'), published(7, '09'), published(6, 10), ...recent]
    const { run, remaining } = cleanup(releases, {}, (list) => {
      if (list[0].id === 7) list.shift()
    })
    await expect(run()).resolves.toBe(2)
    expect(remaining).toEqual(recent)
  })

  it('stops if an older release became a draft or was republished before deletion', async () => {
    for (const change of [{ draft: true }, { published_at: '2026-12-16T12:00:00Z' }]) {
      const { run, effects } = cleanup([...recent, published(6, 10)], change)
      await expect(run()).rejects.toThrow(/Release 6 changed/)
      expect(effects).toEqual([])
    }
  })
})
