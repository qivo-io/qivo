import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { apiClient, listReleases, REPOSITORY } from './deploy-environment.mjs'

const KEEP = 5

async function releasesThroughDeployment(github, run) {
  const releases = (await listReleases(github))
    .filter((release) => !release.draft)
    .map(({ id, tag_name, published_at }) => {
      const date = new Date(published_at)
      const iso = date.toJSON()
      if (!iso || (iso !== published_at && iso.replace('.000Z', 'Z') !== published_at))
        throw new Error(`Invalid publication time for release ${id}.`)
      return { id, tag_name, published_at, time: date.getTime() }
    })
    .sort((a, b) => b.time - a.time || b.id - a.id)
  const deployed = releases.findIndex(
    (release) => release.tag_name === run.head_branch && release.time <= Date.parse(run.created_at),
  )
  return deployed < 0 ? [] : releases.slice(deployed)
}

export async function pruneReleases(github, event, pause = sleep) {
  const run = event.workflow_run
  if (event.action !== 'completed' || run?.conclusion !== 'success' || !run.head_branch) return 0
  const older = (await releasesThroughDeployment(github, run)).slice(KEEP).reverse()
  let deleted = 0
  for (const [index, release] of older.entries()) {
    if (index > 0) {
      await pause(1000)
      const keep = (await releasesThroughDeployment(github, run)).slice(0, KEEP)
      if (keep.length < KEEP || keep.some((item) => item.id === release.id)) break
    }
    const path = `/repos/${REPOSITORY}/releases/${release.id}`
    const current = await github(path, 'GET', undefined, { allowMissing: true })
    if (current === null) continue
    if (
      current?.id !== release.id ||
      current.draft !== false ||
      current.published_at !== release.published_at
    )
      throw new Error(`Release ${release.id} changed during cleanup. Run the workflow again.`)
    await github(path, 'DELETE')
    deleted++
  }
  return deleted
}

if (import.meta.main) {
  if (
    process.env.GITHUB_REPOSITORY !== REPOSITORY ||
    process.env.GITHUB_EVENT_NAME !== 'workflow_run'
  )
    throw new Error('Only the upstream release workflow may prune releases.')
  if (!process.env.GH_TOKEN) throw new Error('GH_TOKEN is required.')
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const github = apiClient('https://api.github.com', process.env.GH_TOKEN)
  const count = await pruneReleases(github, event)
  console.log(`Deleted ${count} older GitHub releases.`)
}
