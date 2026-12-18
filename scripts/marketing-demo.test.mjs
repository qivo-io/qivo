import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fixtureDirectory,
  loadCredentials as loadPrivateCredentials,
  mondayAnchor,
  parseArgs,
  credentialsPath as privateCredentialsPath,
  resolveTarget,
  runMarketingDemo as runCli,
} from './marketing-demo.mjs'

const folders = []
const credentialRoots = new Map()
const NOW = new Date('2026-09-05T23:59:59Z')
const DEV_ENV = {
  QIVO_ENVIRONMENT: 'development',
  CONVEX_DEPLOY_KEY: 'dev:tidy-otter-12|test-private-key',
}
const STAGING_ENV = {
  QIVO_ENVIRONMENT: 'staging',
  SITE_URL: 'https://preview.qivo.io',
  CONVEX_DEPLOY_KEY: 'prod:happy-wolf-34|other-private-key',
  VITE_CONVEX_URL: 'https://tidy-otter-12.convex.cloud',
}
const LOCAL_ENV = {
  QIVO_ENVIRONMENT: 'development',
  QIVO_FIXTURE_LOCAL: 'true',
  QIVO_LOCAL_ADMIN_KEY: 'anonymous-qivo|0111111111111111',
  VITE_CONVEX_URL: 'http://127.0.0.1:3210',
}
const LOCAL = { target: 'local', deployment: 'local-qivo-3210' }
const DEV_TARGET = resolveTarget({ target: 'dev' }, DEV_ENV)
const HUMAN_KEYS = ['nora', 'leo', 'aisha', 'emil', 'daniel', 'sofia', 'ben', 'ingrid']
const PERSON_KEYS = [...HUMAN_KEYS, 'atlas']

function folder() {
  const path = mkdtempSync(join(tmpdir(), 'qivo-marketing-demo-'))
  const privateRoot = mkdtempSync(join(tmpdir(), 'qivo-fixture-credentials-'))
  folders.push(path, privateRoot)
  credentialRoots.set(path, privateRoot)
  return path
}

function loadCredentials(cwd, target, options) {
  return loadPrivateCredentials(credentialRoots.get(cwd), target, options)
}
function credentialsPath(cwd, target) {
  return privateCredentialsPath(credentialRoots.get(cwd), target)
}
function runMarketingDemo(args, dependencies) {
  return runCli(args, {
    ...dependencies,
    env: {
      QIVO_FIXTURE_CREDENTIALS_DIR: credentialRoots.get(dependencies.cwd),
      ...dependencies.env,
    },
  })
}

function writeAvatars(cwd) {
  const assetDir = join(cwd, 'scripts', 'demo', 'assets')
  mkdirSync(assetDir, { recursive: true })
  for (const key of HUMAN_KEYS) writeFileSync(join(assetDir, `${key}.png`), 'test image bytes')
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('date and command safety', () => {
  it('uses the current UTC Monday and accepts an explicit Monday without shifting it', () => {
    expect(mondayAnchor(undefined, NOW)).toBe('2026-08-31')
    expect(mondayAnchor(undefined, new Date('2026-09-07T00:00:00Z'))).toBe('2026-09-07')
    expect(mondayAnchor('2027-01-04')).toBe('2027-01-04')
  })

  it('rejects rolled-over dates, timestamps, non-Mondays, and conflicting flags', () => {
    for (const date of ['2026-02-30', '2026-09-05', '2026-09-07T00:00:00Z', '09/07/2026']) {
      expect(() => mondayAnchor(date)).toThrow(/anchor/)
    }
    expect(() => parseArgs(['seed', '--dev', '--staging'], NOW)).toThrow(/never more/)
    expect(() => parseArgs(['seed', 'reset', '--dev'], NOW)).toThrow(/exactly one/)
    expect(() => parseArgs(['seed'], NOW)).toThrow(/Explicitly/)
    expect(() => parseArgs(['seed', '--dev', '--password', 'do-not-log'], NOW)).toThrow(
      /Unknown argument/,
    )
  })

  it('requires the exact organization token before destructive operations', () => {
    for (const command of ['reset', 'wipe']) {
      expect(() => parseArgs([command, '--staging'], NOW)).toThrow(/confirm northstar-labs/)
      expect(() => parseArgs([command, '--staging', '--confirm', 'another-org'], NOW)).toThrow(
        /confirm northstar-labs/,
      )
      expect(parseArgs([command, '--staging', '--confirm', 'northstar-labs'], NOW).command).toBe(
        command,
      )
      expect(parseArgs([command, '--staging', '--dry-run'], NOW).dryRun).toBe(true)
    }
  })
})

describe('target selection never redirects a deploy key', () => {
  it('rejects an implicit dev deployment mismatch before client creation', async () => {
    const factory = vi.fn()
    for (const VITE_CONVEX_URL of [
      'https://happy-wolf-34.convex.cloud',
      'https://happy-wolf-34.eu-west-1.convex.cloud',
    ]) {
      const env = { ...DEV_ENV, VITE_CONVEX_URL }
      await expect(
        runMarketingDemo(['seed', '--dev'], {
          cwd: folder(),
          env,
          clientFactory: factory,
        }),
      ).rejects.toThrow(/does not match the deploy key/)
      expect(factory).not.toHaveBeenCalled()
      expect(
        resolveTarget({ target: 'dev', url: 'https://tidy-otter-12.eu-west-1.convex.cloud' }, env)
          .url,
      ).toBe('https://tidy-otter-12.eu-west-1.convex.cloud')
    }
  })

  it('refuses environment/flag and explicit URL/key mismatches before client creation', async () => {
    const factory = vi.fn()
    await expect(
      runMarketingDemo(['seed', '--staging'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: factory,
      }),
    ).rejects.toThrow(/does not match/)
    expect(factory).not.toHaveBeenCalled()
    expect(() =>
      resolveTarget({ target: 'dev', url: 'https://happy-wolf-34.convex.cloud' }, DEV_ENV),
    ).toThrow(/does not match/)
    expect(() => resolveTarget({ target: 'dev' }, STAGING_ENV)).toThrow(/does not match/)
  })

  it('uses only the explicitly selected isolated staging key and origin', () => {
    const target = resolveTarget({ target: 'staging' }, STAGING_ENV)
    expect(target.url).toBe('https://happy-wolf-34.convex.cloud')
    expect(target.siteUrl).toBe('https://preview.qivo.io')
    expect(() =>
      resolveTarget({ target: 'staging' }, { ...STAGING_ENV, QIVO_ENVIRONMENT: 'production' }),
    ).toThrow(/does not match/)
    expect(() =>
      resolveTarget({ target: 'staging' }, { ...STAGING_ENV, QIVO_ENVIRONMENT: undefined }),
    ).toThrow(/does not match/)
    expect(() => resolveTarget({ target: 'prod' }, STAGING_ENV)).toThrow(/disabled/)
    expect(() => parseArgs(['seed', '--prod'], NOW)).toThrow(/Unknown argument/)
    expect(() =>
      resolveTarget({ target: 'staging' }, { ...STAGING_ENV, SITE_URL: 'https://qivo.io' }),
    ).toThrow(/nonproduction/)
    expect(() =>
      resolveTarget({ target: 'staging' }, { ...STAGING_ENV, APP_MODE: 'demo' }),
    ).toThrow(/does not match/)
    expect(() =>
      resolveTarget(
        { target: 'staging' },
        {
          QIVO_ENVIRONMENT: 'staging',
          CONVEX_DEPLOY_KEY_PRODUCTION: STAGING_ENV.CONVEX_DEPLOY_KEY,
        },
      ),
    ).toThrow(/Set the isolated/)
  })

  it('rejects non-deployment keys and URLs that could leak admin credentials', () => {
    for (const key of [
      'preview:team:project|secret',
      'project:team:project|secret',
      'dev:tidy-otter-12',
      'dev:tidy-otter-12|',
    ]) {
      expect(() =>
        resolveTarget({ target: 'dev' }, { ...DEV_ENV, CONVEX_DEPLOY_KEY: key }),
      ).toThrow(/deployment-scoped/)
    }
    for (const url of [
      'https://example.com',
      'http://tidy-otter-12.convex.cloud',
      'https://tidy-otter-12.convex.cloud/path',
      'https://user:password@tidy-otter-12.convex.cloud',
      'https://tidy-otter-12.convex.cloud/?token=private',
    ]) {
      expect(() => resolveTarget({ target: 'dev', url }, DEV_ENV)).toThrow(/canonical HTTPS/)
    }
    expect(() => resolveTarget({ target: 'dev', siteUrl: 'https://qivo.io' }, DEV_ENV)).toThrow(
      /nonproduction/,
    )
    expect(() =>
      resolveTarget({ target: 'staging', siteUrl: 'http://preview.qivo.io' }, STAGING_ENV),
    ).toThrow(/HTTPS/)
  })

  it('keeps a regional URL for the key deployment and refuses look-alike hosts', async () => {
    const regional = 'https://tidy-otter-12.eu-west-1.convex.cloud'
    for (const env of [DEV_ENV, { ...DEV_ENV, VITE_CONVEX_URL: regional }]) {
      expect(resolveTarget({ target: 'dev', url: regional }, env)).toMatchObject({
        deployment: 'tidy-otter-12',
        url: regional,
      })
    }
    expect(resolveTarget({ target: 'dev' }, { ...DEV_ENV, VITE_CONVEX_URL: regional }).url).toBe(
      regional,
    )
    expect(resolveTarget({ target: 'dev' }, { VITE_CONVEX_URL: regional }, false)).toMatchObject({
      deployment: 'tidy-otter-12',
      url: regional,
    })
    expect(() =>
      resolveTarget(
        { target: 'dev', url: 'https://happy-wolf-34.eu-west-1.convex.cloud' },
        DEV_ENV,
      ),
    ).toThrow(/does not match/)
    for (const url of [
      'http://tidy-otter-12.eu-west-1.convex.cloud',
      'https://user:password@tidy-otter-12.eu-west-1.convex.cloud',
      'https://tidy-otter-12.user:password@happy-wolf-34.convex.cloud',
      'https://tidy-otter-12.eu-west-1.convex.cloud.example.com',
      'https://tidy-otter-12.eu-west-1.convex.cloud.',
      'https://tidy-otter-12.eu-west-1.convex.cloud:8443',
      'https://tidy-otter-12.eu-west-1.convex.cloud:443',
      'https://tidy-otter-12.eu-west-1.convex.cloud/path/..',
      'https://tidy-otter-12.eu-west-1.convex.cloud?',
      'https://tidy-otter-12.eu-west-1.convex.cloud#',
      ' https://tidy-otter-12.eu-west-1.convex.cloud',
      'https://tidy-otter-12.eu-west-1.extra.convex.cloud',
      'https://tidy-otter-12.example.convex.cloud',
      'https://tidy-otter-12.eu-west-1.convex.site',
      'https://api.qivo.io',
    ]) {
      expect(() => resolveTarget({ target: 'dev', url }, DEV_ENV), url).toThrow(/canonical HTTPS/)
    }
    // An app URL naming the key's deployment on a foreign host fails closed.
    expect(() =>
      resolveTarget(
        { target: 'dev' },
        { ...DEV_ENV, VITE_CONVEX_URL: 'https://tidy-otter-12.convex.cloud.example.com' },
      ),
    ).toThrow(/canonical HTTPS/)
    const stop = new Error('client stopped before network')
    const factory = vi.fn(() => {
      throw stop
    })
    await expect(
      runMarketingDemo(['seed', '--dev'], {
        cwd: folder(),
        env: { ...DEV_ENV, VITE_CONVEX_URL: regional },
        clientFactory: factory,
      }),
    ).rejects.toBe(stop)
    expect(factory).toHaveBeenCalledWith(regional)
    factory.mockClear()
    await expect(
      runMarketingDemo(['seed', '--dev', '--url', 'https://tidy-otter-12.example.convex.cloud'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: factory,
      }),
    ).rejects.toThrow(/canonical HTTPS/)
    expect(factory).not.toHaveBeenCalled()
  })

  it('takes a local backend only on loopback HTTP origins, with its admin key and the opt-in', async () => {
    expect(resolveTarget(LOCAL, LOCAL_ENV)).toEqual({
      target: 'local',
      deployment: 'local-qivo-3210',
      url: 'http://127.0.0.1:3210',
      siteUrl: 'http://localhost:5199',
      key: LOCAL_ENV.QIVO_LOCAL_ADMIN_KEY,
    })
    expect(
      resolveTarget(
        { ...LOCAL, url: 'http://localhost:3236/', siteUrl: 'http://127.0.0.1:5241' },
        LOCAL_ENV,
      ),
    ).toMatchObject({ url: 'http://localhost:3236', siteUrl: 'http://127.0.0.1:5241' })
    expect(parseArgs(['seed', '--local', '--deployment', 'local-qivo-3210'])).toMatchObject(LOCAL)
    for (const [options, env, message] of [
      [LOCAL, { ...LOCAL_ENV, QIVO_FIXTURE_LOCAL: undefined }, /QIVO_FIXTURE_LOCAL=true/],
      [LOCAL, { ...LOCAL_ENV, QIVO_ENVIRONMENT: 'production' }, /refuses a staging/],
      [LOCAL, { ...LOCAL_ENV, QIVO_ENVIRONMENT: 'staging' }, /refuses a staging/],
      [LOCAL, { ...LOCAL_ENV, QIVO_ENVIRONMENT: 'demo' }, /refuses a staging/],
      [LOCAL, { ...LOCAL_ENV, APP_MODE: 'demo' }, /refuses a staging/],
      [LOCAL, { ...LOCAL_ENV, CONVEX_DEPLOY_KEY: DEV_ENV.CONVEX_DEPLOY_KEY }, /CONVEX_DEPLOY_KEY/],
      [LOCAL, { ...LOCAL_ENV, QIVO_LOCAL_ADMIN_KEY: undefined }, /QIVO_LOCAL_ADMIN_KEY/],
      [LOCAL, { ...LOCAL_ENV, QIVO_LOCAL_ADMIN_KEY: 'prod:happy-wolf-34|k' }, /local backend/],
      [{ target: 'local' }, LOCAL_ENV, /--deployment/],
      [{ ...LOCAL, deployment: 'happy-wolf-34' }, LOCAL_ENV, /--deployment/],
      // names the credentials file would refuse
      [{ ...LOCAL, deployment: 'local-abc9' }, LOCAL_ENV, /--deployment/],
      [{ ...LOCAL, deployment: 'local--3210' }, LOCAL_ENV, /--deployment/],
      [{ ...LOCAL, url: 'https://happy-wolf-34.convex.cloud' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, url: 'http://10.0.0.5:3210' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, url: 'http://localhost.example.com:3210' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, url: 'http://127.0.0.1:3210/api' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, url: 'http://user@127.0.0.1:3210' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, url: 'http://127.0.0.1:99999' }, LOCAL_ENV, /loopback HTTP backend/],
      [{ ...LOCAL, siteUrl: 'http://localhost:70000' }, LOCAL_ENV, /loopback HTTP site/],
      [LOCAL, { ...LOCAL_ENV, VITE_CONVEX_URL: 'https://happy-wolf-34.convex.cloud' }, /backend/],
      [{ ...LOCAL, siteUrl: 'https://preview.qivo.io' }, LOCAL_ENV, /loopback HTTP site/],
      [{ ...LOCAL, siteUrl: 'https://qivo.io' }, LOCAL_ENV, /loopback HTTP site/],
    ])
      expect(() => resolveTarget(options, env), JSON.stringify(options)).toThrow(message)
    expect(() => parseArgs(['seed', '--dev', '--deployment', 'local-qivo-3210'])).toThrow(
      /--local backend only/,
    )
    expect(() => parseArgs(['seed', '--dev', '--local'])).toThrow(/never more/)
  })

  it('sends a local run to its own backend with its admin key only', async () => {
    const stop = new Error('client stopped before network')
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => {
        throw stop
      }),
    }
    const factory = vi.fn(() => client)
    await expect(
      runMarketingDemo(['seed', '--local', '--deployment', 'local-qivo-3210'], {
        cwd: folder(),
        env: LOCAL_ENV,
        clientFactory: factory,
      }),
    ).rejects.toThrow(/raw server errors are withheld/)
    expect(factory).toHaveBeenCalledWith('http://127.0.0.1:3210')
    expect(client.setAdminAuth).toHaveBeenCalledWith(LOCAL_ENV.QIVO_LOCAL_ADMIN_KEY)
    expect(client.query.mock.calls[0][1]).toEqual({ expected_site_url: 'http://localhost:5199' })
  })

  it('allows a fully offline plan without a deploy key and writes nothing', async () => {
    const cwd = folder()
    const factory = vi.fn()
    const log = vi.fn()
    for (const args of [[], ['seed', '--dev', '--dry-run'], ['reset', '--dev', '--dry-run']]) {
      await expect(
        runMarketingDemo(args, { cwd, env: {}, now: NOW, clientFactory: factory, log }),
      ).resolves.toMatchObject({ kind: 'plan', anchor: '2026-08-31' })
    }
    expect(factory).not.toHaveBeenCalled()
    expect(existsSync(join(cwd, '.local'))).toBe(false)
    expect(JSON.stringify(log.mock.calls)).toContain('Reset runs two steps, wipe then seed')
  })
})

describe('private, persistent credentials', () => {
  it('persists strong individual passwords once with private permissions', () => {
    const cwd = folder()
    const first = loadCredentials(cwd, DEV_TARGET, { create: true })
    const second = loadCredentials(cwd, DEV_TARGET, { create: true })
    expect(second).toEqual(first)
    expect(first.value.accounts).toHaveLength(8)
    expect(new Set(first.value.accounts.map((account) => account.password)).size).toBe(8)
    expect(
      first.value.accounts.every(
        (account) => account.password.length >= 43 && account.email.endsWith('@demo.qivo.io'),
      ),
    ).toBe(true)
    expect(statSync(first.path).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(first.path)).mode & 0o777).toBe(0o700)
  })

  it('loads a file written before Ingrid joined the dataset, but not one that lacks anyone else', () => {
    const cwd = folder()
    const credentials = loadCredentials(cwd, DEV_TARGET, { create: true })
    const without = (key) => ({
      ...credentials.value,
      accounts: credentials.value.accounts.filter((account) => account.key !== key),
    })
    writeFileSync(credentials.path, JSON.stringify(without('ingrid')))
    expect(loadCredentials(cwd, DEV_TARGET).value).toEqual(without('ingrid'))
    writeFileSync(credentials.path, JSON.stringify(without('leo')))
    expect(() => loadCredentials(cwd, DEV_TARGET)).toThrow(/invalid or belongs/)
  })

  it('never creates substitute passwords for an already provisioned demo', () => {
    const cwd = folder()
    expect(loadCredentials(cwd, DEV_TARGET)).toBeNull()
    expect(existsSync(join(cwd, '.local'))).toBe(false)
  })

  it('refuses a file bound to a different deployment without overwriting it', () => {
    const cwd = folder()
    const credentials = loadCredentials(cwd, DEV_TARGET, { create: true })
    const other = { ...credentials.value, deployment_url: 'https://happy-wolf-34.convex.cloud' }
    writeFileSync(credentials.path, JSON.stringify(other))
    expect(() => loadCredentials(cwd, DEV_TARGET, { create: true })).toThrow(/another deployment/)
    expect(JSON.parse(readFileSync(credentials.path, 'utf8'))).toEqual(other)
  })

  it('refuses unrelated, corrupt, or publicly readable credential files', () => {
    const cwd = folder()
    const credentials = loadCredentials(cwd, DEV_TARGET, { create: true })
    writeFileSync(credentials.path, '{invalid')
    expect(() => loadCredentials(cwd, DEV_TARGET, { create: true })).toThrow(/invalid/)
    expect(readFileSync(credentials.path, 'utf8')).toBe('{invalid')
    writeFileSync(credentials.path, JSON.stringify(credentials.value))
    chmodSync(credentials.path, 0o644)
    expect(() => loadCredentials(cwd, DEV_TARGET, { create: true })).toThrow(/private/)
  })

  it('refuses symlinked directories and files', () => {
    const cwd = folder()
    const destination = folder()
    symlinkSync(destination, dirname(credentialsPath(cwd, DEV_TARGET)))
    expect(() => loadCredentials(cwd, DEV_TARGET, { create: true })).toThrow(/symlinks/)
    const safe = folder()
    const credentials = loadCredentials(safe, DEV_TARGET, { create: true })
    const outside = join(destination, 'other.json')
    writeFileSync(outside, 'do not overwrite', { mode: 0o600 })
    rmSync(credentials.path)
    symlinkSync(outside, credentials.path)
    expect(() => loadCredentials(safe, DEV_TARGET, { create: true })).toThrow(/symlinks/)
    expect(readFileSync(outside, 'utf8')).toBe('do not overwrite')
  })

  it('lets only a local backend keep credentials in the checkout, under a git-ignored dev-temp/', () => {
    const cwd = folder()
    // only this repository's rules count, not the machine's global ignore file
    // or the repository a Git hook names in GIT_DIR
    for (const name of Object.keys(process.env))
      if (name.startsWith('GIT_')) vi.stubEnv(name, undefined)
    vi.stubEnv('HOME', cwd)
    vi.stubEnv('XDG_CONFIG_HOME', cwd)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    spawnSync('git', ['init', '--quiet'], { cwd })
    writeFileSync(join(cwd, '.gitignore'), 'dev-temp/\n')
    const ignored = join(cwd, 'dev-temp', 'credentials')
    const tracked = join(cwd, 'credentials')
    for (const directory of [ignored, tracked]) {
      mkdirSync(directory, { recursive: true })
      chmodSync(directory, 0o700)
    }
    const env = (directory) => ({ QIVO_FIXTURE_CREDENTIALS_DIR: directory })
    expect(fixtureDirectory(cwd, env(ignored), { local: true })).toBe(realpathSync(ignored))
    expect(() => fixtureDirectory(cwd, env(ignored))).toThrow(/outside the application checkout\.$/)
    expect(() => fixtureDirectory(cwd, env(tracked), { local: true })).toThrow(/dev-temp/)
    writeFileSync(join(cwd, '.gitignore'), '')
    expect(() => fixtureDirectory(cwd, env(ignored), { local: true })).toThrow(/dev-temp/)
    // the config the user's git reads counts: GIT_CONFIG_GLOBAL replaces
    // ~/.gitconfig, whose excludes file would ignore dev-temp/
    writeFileSync(join(cwd, 'excludes'), 'dev-temp/\n')
    writeFileSync(join(cwd, '.gitconfig'), `[core]\n\texcludesFile = ${join(cwd, 'excludes')}\n`)
    expect(fixtureDirectory(cwd, env(ignored), { local: true })).toBe(realpathSync(ignored))
    writeFileSync(join(cwd, 'empty.gitconfig'), '')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(cwd, 'empty.gitconfig'))
    expect(() => fixtureDirectory(cwd, env(ignored), { local: true })).toThrow(/dev-temp/)
    // another repository that ignores dev-temp/ does not count for this checkout
    const other = folder()
    spawnSync('git', ['init', '--quiet'], { cwd: other })
    writeFileSync(join(other, '.git', 'info', 'exclude'), 'dev-temp/\n')
    vi.stubEnv('GIT_DIR', join(other, '.git'))
    expect(() => fixtureDirectory(cwd, env(ignored), { local: true })).toThrow(/dev-temp/)
  })
})

describe('resumable seed execution', () => {
  it('saves secrets before provision, sends hashes only, uploads only human portraits, and never logs secrets', async () => {
    const cwd = folder()
    writeAvatars(cwd)
    let state = 'absent'
    let credentialSetId
    const calls = []
    const log = vi.fn()
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({
        state,
        people: state === 'absent' ? [] : PERSON_KEYS.map((key) => ({ key })),
        counts: { users: state === 'absent' ? 0 : PERSON_KEYS.length },
        anchor: '2026-08-31',
        credential_set_id: credentialSetId,
      })),
      mutation: vi.fn(async (reference, args) => {
        const name = getFunctionName(reference).split(':').at(-1)
        calls.push({ name, args })
        if (name === 'provision') {
          expect(existsSync(credentialsPath(cwd, DEV_TARGET))).toBe(true)
          expect(Object.keys(args.password_hashes)).toHaveLength(8)
          expect(
            Object.values(args.password_hashes).every((hash) => hash.startsWith('hash:')),
          ).toBe(true)
          state = 'empty'
          credentialSetId = args.credential_set_id
          return { state, credential_set_id: credentialSetId }
        }
        if (name === 'avatarUpload')
          return 'https://tidy-otter-12.convex.cloud/api/storage/upload/test'
        if (name === 'apply') state = 'ready'
        return null
      }),
    }
    const upload = vi.fn(async () => ({
      ok: true,
      json: async () => ({ storageId: 'test-storage-id' }),
    }))
    await runMarketingDemo(['seed', '--dev'], {
      cwd,
      env: DEV_ENV,
      now: NOW,
      clientFactory: () => client,
      hash: async (password) => `hash:${password.length}`,
      upload,
      log,
    })
    expect(client.setAdminAuth).toHaveBeenCalledWith(DEV_ENV.CONVEX_DEPLOY_KEY)
    expect(upload).toHaveBeenCalledTimes(8)
    for (const operation of ['avatarUpload', 'adoptAvatar']) {
      const people = calls.filter((c) => c.name === operation).map((c) => c.args.person)
      expect(people.toSorted()).toEqual(HUMAN_KEYS.toSorted())
    }
    expect(calls.at(-1)).toMatchObject({
      name: 'apply',
      args: { mode: 'seed', anchor: '2026-08-31' },
    })
    const secretFile = loadCredentials(cwd, DEV_TARGET)
    const output = JSON.stringify(log.mock.calls)
    const wire = JSON.stringify(calls)
    for (const account of secretFile.value.accounts) {
      expect(output).not.toContain(account.password)
      expect(wire).not.toContain(account.password)
    }
    expect(output).not.toContain(DEV_ENV.CONVEX_DEPLOY_KEY)
  })

  it("refuses to advertise a losing concurrent clone's passwords as the live credentials", async () => {
    const cwd = folder()
    writeAvatars(cwd)
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({ state: 'absent', counts: { users: 0 } })),
      mutation: vi.fn(async () => ({
        state: 'empty',
        credential_set_id: 'another-clone-created-these-logins',
      })),
    }
    const log = vi.fn()
    const upload = vi.fn()
    await expect(
      runMarketingDemo(['seed', '--dev'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        hash: async () => 'test-hash',
        log,
        upload,
      }),
    ).rejects.toThrow(/does not match the demo login receipt/)
    expect(client.mutation).toHaveBeenCalledTimes(1)
    expect(getFunctionName(client.mutation.mock.calls[0][0])).toBe(
      'internal/marketingDemo:provision',
    )
    expect(upload).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    const credentials = loadCredentials(cwd, DEV_TARGET)
    expect(credentials.value.credential_set_id).toBe(
      client.mutation.mock.calls[0][1].credential_set_id,
    )
    expect(credentials.value.credential_set_id).not.toBe('another-clone-created-these-logins')
  })

  it("adds a newcomer's login on reset of a demo provisioned before them, saving the password first and before any wipe", async () => {
    const cwd = folder()
    writeAvatars(cwd)
    const created = loadCredentials(cwd, DEV_TARGET, { create: true }).value
    const old = {
      ...created,
      accounts: created.accounts.filter((account) => account.key !== 'ingrid'),
    }
    writeFileSync(credentialsPath(cwd, DEV_TARGET), JSON.stringify(old))
    let provisioned = false
    const calls = []
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async (reference) => {
        calls.push(getFunctionName(reference))
        return {
          state: 'ready',
          org_id: 'northstar-org',
          credential_set_id: old.credential_set_id,
          people: PERSON_KEYS.map((key) => {
            if (key === 'ingrid') return { key, name: 'Ingrid Holm', provisioned }
            if (key === 'atlas') return { key, has_avatar: false, provisioned: true }
            if (key === 'leo') return { key, has_avatar: provisioned, provisioned: true }
            return { key, avatar_storage_id: 'existing', provisioned: true }
          }),
        }
      }),
      mutation: vi.fn(async (reference, args) => {
        const name = getFunctionName(reference)
        calls.push(name === 'internal/marketingDemo:apply' ? args.mode : name)
        if (name === 'internal/marketingDemo:provision') {
          const saved = loadCredentials(cwd, DEV_TARGET).value
          expect(saved.accounts.filter((account) => account.key !== 'ingrid')).toEqual(old.accounts)
          const ingrid = saved.accounts.find((account) => account.key === 'ingrid')
          expect(args.password_hashes).toEqual({ ingrid: `hash:${ingrid.password}` })
          provisioned = true
          return { credential_set_id: old.credential_set_id }
        }
        return name === 'deletedItems:purgeOrg' ? { done: true } : null
      }),
    }
    await runMarketingDemo(['reset', '--dev', '--confirm', 'northstar-labs'], {
      cwd,
      env: DEV_ENV,
      now: NOW,
      clientFactory: () => client,
      hash: async (password) => `hash:${password}`,
      upload: async () => ({ ok: true, json: async () => ({ storageId: 'ingrid-portrait' }) }),
      log: vi.fn(),
    })
    expect(calls.filter((name) => name !== 'internal/marketingDemo:inspect')).toEqual([
      'internal/marketingDemo:provision',
      'internal/marketingDemo:avatarUpload',
      'internal/marketingDemo:adoptAvatar',
      'internal/marketingDemo:checkReserved',
      'deletedItems:purgeOrg',
      'wipe',
      'seed',
    ])
    expect(loadCredentials(cwd, DEV_TARGET).value.accounts.map((a) => a.key)).toEqual([
      ...old.accounts.map((account) => account.key),
      'ingrid',
    ])
    expect(statSync(credentialsPath(cwd, DEV_TARGET)).mode & 0o777).toBe(0o600)
  })

  it('provisions a demo that does not exist yet from a file saved before a newcomer, adding their account first', async () => {
    const cwd = folder()
    writeAvatars(cwd)
    const created = loadCredentials(cwd, DEV_TARGET, { create: true }).value
    const old = {
      ...created,
      accounts: created.accounts.filter((account) => account.key !== 'ingrid'),
    }
    writeFileSync(credentialsPath(cwd, DEV_TARGET), JSON.stringify(old))
    let sent
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({ state: 'absent', counts: { users: 0 } })),
      mutation: vi.fn(async (_reference, args) => {
        sent = args.password_hashes
        return { state: 'empty', credential_set_id: 'stops-the-run-here' }
      }),
    }
    await expect(
      runMarketingDemo(['seed', '--dev'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        hash: async (password) => `hash:${password}`,
        log: vi.fn(),
        upload: vi.fn(),
      }),
    ).rejects.toThrow(/does not match the demo login receipt/)
    const saved = loadCredentials(cwd, DEV_TARGET).value
    expect(saved.accounts.slice(0, -1)).toEqual(old.accounts)
    expect(saved.accounts.at(-1).key).toBe('ingrid')
    expect(sent).toEqual(
      Object.fromEntries(saved.accounts.map(({ key, password }) => [key, `hash:${password}`])),
    )
  })

  it('checks an existing credential stash against the server receipt before resetting work', async () => {
    const cwd = folder()
    const credentials = loadCredentials(cwd, DEV_TARGET, { create: true })
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({
        state: 'ready',
        credential_set_id: 'a-different-credential-set',
        people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
      })),
      mutation: vi.fn(),
    }
    await expect(
      runMarketingDemo(['reset', '--dev', '--confirm', 'northstar-labs'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }),
    ).rejects.toThrow(/does not match the demo login receipt/)
    expect(client.mutation).not.toHaveBeenCalled()
    expect(loadCredentials(cwd, DEV_TARGET)).toEqual(credentials)
  })

  // Each command sends exactly its own apply modes: a seed must not wipe a
  // ready demo's manual edits, a wipe must not reseed, and a reset is two
  // transactions, wipe then seed, for the same anchor. A wipe and a reset
  // first empty Deleted items, which the wipe requires.
  it.each([
    ['seed', ['seed'], 'No local credentials file'],
    ['wipe', ['purge', 'wipe'], 'Demo work removed'],
    ['reset', ['purge', 'wipe', 'seed'], 'No local credentials file'],
  ])(
    'runs %s on a ready demo as %j without new credentials or portraits',
    async (command, modes, message) => {
      const cwd = folder()
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'ready',
          org_id: 'northstar-org',
          people: PERSON_KEYS.map((key) =>
            key === 'atlas' ? { key, has_avatar: true } : { key, avatar_storage_id: 'existing' },
          ),
          counts: { users: PERSON_KEYS.length },
        })),
        mutation: vi.fn(async (reference) =>
          getFunctionName(reference) === 'deletedItems:purgeOrg' ? { done: true } : null,
        ),
      }
      const log = vi.fn()
      await runMarketingDemo([command, '--dev', '--confirm', 'northstar-labs'], {
        cwd,
        env: DEV_ENV,
        now: NOW,
        clientFactory: () => client,
        log,
      })
      const calls = client.mutation.mock.calls.map(([reference, args]) => [
        getFunctionName(reference),
        args,
      ])
      expect(
        calls.map(([name, args]) => (name === 'deletedItems:purgeOrg' ? 'purge' : args.mode)),
      ).toEqual(modes)
      for (const [name, args] of calls) {
        if (name === 'deletedItems:purgeOrg') expect(args).toEqual({ org_id: 'northstar-org' })
        else {
          expect(name).toBe('internal/marketingDemo:apply')
          expect(args.anchor).toBe('2026-08-31')
        }
      }
      expect(existsSync(join(cwd, '.local'))).toBe(false)
      expect(JSON.stringify(log.mock.calls)).toContain(message)
    },
  )

  it('purges Deleted items batch by batch before the wipe, and stops when they will not empty', async () => {
    const run = async (batches) => {
      let left = batches
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'ready',
          org_id: 'northstar-org',
          people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
        })),
        mutation: vi.fn(async (reference) => {
          if (getFunctionName(reference) !== 'deletedItems:purgeOrg') return null
          left -= 1
          return { done: left <= 0 }
        }),
      }
      const outcome = await runMarketingDemo(['wipe', '--dev', '--confirm', 'northstar-labs'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }).catch((error) => error)
      return { outcome, names: client.mutation.mock.calls.map(([ref]) => getFunctionName(ref)) }
    }
    const three = await run(3)
    expect(three.outcome).toMatchObject({ kind: 'complete' })
    expect(three.names).toEqual([
      'deletedItems:purgeOrg',
      'deletedItems:purgeOrg',
      'deletedItems:purgeOrg',
      'internal/marketingDemo:apply',
    ])
    // a trash that never empties stops the command before anything is wiped
    const endless = await run(Number.POSITIVE_INFINITY)
    expect(endless.outcome.message).toContain('Re-run the same command')
    expect(endless.names).not.toContain('internal/marketingDemo:apply')
  })

  it('repeats the wipe until the backend says it is done, and stops after WIPE_STEPS', async () => {
    const run = async (command, answers) => {
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'ready',
          org_id: 'northstar-org',
          people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
        })),
        mutation: vi.fn(async (reference, args) => {
          if (getFunctionName(reference) === 'deletedItems:purgeOrg') return { done: true }
          return args.mode === 'wipe' ? answers(client.mutation.mock.calls.length) : null
        }),
      }
      const outcome = await runMarketingDemo([command, '--dev', '--confirm', 'northstar-labs'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }).catch((error) => error)
      return { outcome, modes: client.mutation.mock.calls.slice(1).map(([, args]) => args.mode) }
    }
    // the third wipe call finishes; the purge was the first call
    const batched = await run('reset', (n) => ({ state: 'empty', wipe_done: n >= 4 }))
    expect(batched.outcome).toMatchObject({ kind: 'complete' })
    expect(batched.modes).toEqual(['wipe', 'wipe', 'wipe', 'seed'])
    // a backend that wipes in one call answers no wipe_done
    expect((await run('wipe', () => ({ state: 'empty' }))).modes).toEqual(['wipe'])
    const endless = await run('reset', () => ({ state: 'empty', wipe_done: false }))
    expect(endless.outcome.message).toContain('not wiped yet. Re-run the same command')
    expect(endless.modes).toHaveLength(2000)
    expect(endless.modes).not.toContain('seed')
  })

  it('runs every part of the reserved id check before anything is deleted, and stops at a refused part', async () => {
    const run = async (command, refusedPart) => {
      const calls = []
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async (reference, args) => {
          const name = getFunctionName(reference).split(':').at(-1)
          if (name !== 'checkReserved')
            return {
              state: 'ready',
              org_id: 'northstar-org',
              people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
            }
          calls.push(`check ${args.part}`)
          if (args.part === refusedPart)
            throw Object.assign(new Error('refused'), {
              data: {
                code: 'conflict',
                message: 'marketing demo: reserved task id belongs to another organization',
              },
            })
          return { parts: 3 }
        }),
        mutation: vi.fn(async (reference, args) => {
          const name = getFunctionName(reference)
          calls.push(name === 'deletedItems:purgeOrg' ? 'purge' : args.mode)
          return name === 'deletedItems:purgeOrg' ? { done: true } : null
        }),
      }
      const outcome = await runMarketingDemo([command, '--dev', '--confirm', 'northstar-labs'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }).catch((error) => error)
      return { outcome, calls }
    }
    for (const command of ['wipe', 'reset']) {
      const passed = await run(command)
      expect(passed.outcome).toMatchObject({ kind: 'complete' })
      expect(passed.calls.slice(0, 4)).toEqual(['check 0', 'check 1', 'check 2', 'purge'])
      const refused = await run(command, 1)
      expect(refused.calls).toEqual(['check 0', 'check 1'])
      expect(refused.outcome.message).toContain('reserved id check (conflict)')
    }
  })

  it('repeats the seed until the backend says it is done, resumes after a failed step, and names a timeout', async () => {
    const run = async (command, answer) => {
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'seeding',
          org_id: 'northstar-org',
          people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
        })),
        mutation: vi.fn(async (reference, args) => {
          if (getFunctionName(reference) === 'deletedItems:purgeOrg') return { done: true }
          return args.mode === 'seed'
            ? answer(client.mutation.mock.calls.filter(([, a]) => a.mode === 'seed').length)
            : null
        }),
      }
      const outcome = await runMarketingDemo([command, '--dev', '--confirm', 'northstar-labs'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }).catch((error) => error)
      return { outcome, modes: client.mutation.mock.calls.map(([, args]) => args.mode) }
    }
    const steps = (n) => (n < 4 ? { state: 'seeding', seed_done: false, seed_step: n } : null)
    // a half-seeded demo continues: the fourth seed call finishes
    const batched = await run('seed', steps)
    expect(batched.outcome).toMatchObject({ kind: 'complete' })
    expect(batched.modes).toEqual(['seed', 'seed', 'seed', 'seed'])
    const endless = await run('seed', () => ({ state: 'seeding', seed_done: false }))
    expect(endless.outcome.message).toContain('not seeded yet. Re-run seed with the same anchor')
    expect(endless.modes).toHaveLength(100)
    // a step past Convex's time limit says so, without the raw server text
    const timeout = (n) => {
      if (n === 3)
        throw new Error('[Request ID: 1] Function execution timed out (maximum duration: 1s)')
      return steps(n)
    }
    const timedOut = await run('seed', timeout)
    expect(timedOut.modes).toEqual(['seed', 'seed', 'seed'])
    expect(timedOut.outcome.message).toBe(
      "Demo request timed out during demo work seed: the call passed Convex's time limit, so nothing it wrote was kept. Re-run seed with the same anchor to continue from the step that failed.",
    )
    // a reset's seed says to re-run the reset instead
    const resetTimedOut = await run('reset', timeout)
    expect(resetTimedOut.outcome.message).toContain("passed Convex's time limit")
    expect(resetTimedOut.outcome.message).toContain('Re-run the same reset command')
    expect(resetTimedOut.outcome.message).not.toContain('Re-run seed')
    // a refusal is not a step to repeat, so it gets no resume advice
    const refused = await run('seed', () => {
      throw Object.assign(new Error('refused'), {
        data: { message: 'marketing demo: use reset to change dates or dataset version' },
      })
    })
    expect(refused.outcome.message).toBe(
      'Request refused during demo work seed: marketing demo: use reset to change dates or dataset version.',
    )
    // a step that finds a seeded row gone can only be replaced by a reset
    for (const sentence of [
      'marketing demo: a seeded task is missing; use reset to replace it',
      'marketing demo: a seeded project is missing; use reset to replace it',
      'marketing demo: a seeded label is missing; use reset to replace it',
      'marketing demo: a seeded parent task moved to another project; use reset to replace it',
      'marketing demo: work changed during the seed; use reset to replace it',
    ]) {
      const gone = await run('seed', () => {
        throw Object.assign(new Error('refused'), { data: { code: 'rule', message: sentence } })
      })
      expect(gone.outcome.message).toBe(`Request refused during demo work seed: ${sentence}.`)
    }
  })

  it('says the demo may be empty and to re-run reset only when the seed fails after the wipe', async () => {
    const run = async (failing) => {
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'ready',
          people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
        })),
        mutation: vi.fn(async (reference, args) => {
          if (getFunctionName(reference) === 'deletedItems:purgeOrg') return { done: true }
          if (args.mode === failing)
            throw new Error(`Request included ${DEV_ENV.CONVEX_DEPLOY_KEY}`)
          return null
        }),
      }
      const log = vi.fn()
      const error = await runMarketingDemo(['reset', '--dev', '--confirm', 'northstar-labs'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log,
      }).catch((error) => error)
      expect(log).not.toHaveBeenCalled()
      expect(error.message).not.toContain(DEV_ENV.CONVEX_DEPLOY_KEY)
      return { error, modes: client.mutation.mock.calls.map(([, args]) => args.mode) }
    }
    const seedFailed = await run('seed')
    expect(seedFailed.modes).toEqual([undefined, 'wipe', 'seed'])
    expect(seedFailed.error.message).toContain('demo work seed')
    expect(seedFailed.error.message).toContain('the demo may now be empty')
    expect(seedFailed.error.message).toContain('Re-run the same reset command')
    // a refused wipe changed nothing: no seed attempt and no empty-demo claim
    const wipeFailed = await run('wipe')
    expect(wipeFailed.modes).toEqual([undefined, 'wipe'])
    expect(wipeFailed.error.message).toContain('demo work wipe')
    expect(wipeFailed.error.message).not.toContain('empty')
  })

  it('treats wiping an absent demo as a no-op without provisioning anything', async () => {
    const cwd = folder()
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({ state: 'absent', counts: { users: 0 } })),
      mutation: vi.fn(),
    }
    await expect(
      runMarketingDemo(['wipe', '--dev', '--confirm', 'northstar-labs'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }),
    ).resolves.toMatchObject({ kind: 'complete', state: 'absent' })
    expect(client.mutation).not.toHaveBeenCalled()
    expect(existsSync(join(cwd, '.local'))).toBe(false)
  })

  it('rejects oversized portraits before creating credentials or accounts', async () => {
    const cwd = folder()
    const assetDir = join(cwd, 'scripts', 'demo', 'assets')
    mkdirSync(assetDir, { recursive: true })
    writeFileSync(join(assetDir, 'nora.png'), Buffer.alloc(2 * 1024 * 1024 + 1))
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => ({ state: 'absent', counts: { users: 0 } })),
      mutation: vi.fn(),
    }
    await expect(
      runMarketingDemo(['seed', '--dev'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }),
    ).rejects.toThrow(/2 MiB/)
    expect(client.mutation).not.toHaveBeenCalled()
    expect(existsSync(join(cwd, '.local'))).toBe(false)
  })

  it('repeats an exact known refusal so the date-reset remedy remains actionable', async () => {
    const message = 'marketing demo: use reset to change dates or dataset version'
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => {
        throw { data: { code: 'rule', message } }
      }),
    }
    await expect(
      runMarketingDemo(['seed', '--dev'], {
        cwd: folder(),
        env: DEV_ENV,
        clientFactory: () => client,
        log: vi.fn(),
      }),
    ).rejects.toThrow(message)
  })

  it('withholds raw server errors and writes no credentials before inspection', async () => {
    const cwd = folder()
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => {
        throw new Error(`Request included ${DEV_ENV.CONVEX_DEPLOY_KEY}`)
      }),
    }
    const error = await runMarketingDemo(['seed', '--dev'], {
      cwd,
      env: DEV_ENV,
      clientFactory: () => client,
      log: vi.fn(),
    }).catch((error) => error)
    expect(error.message).toContain('inspection')
    expect(error.message).not.toContain(DEV_ENV.CONVEX_DEPLOY_KEY)
    expect(existsSync(join(cwd, '.local'))).toBe(false)
  })

  it.each([
    ['runInternalQueries', 'inspection', 'query'],
    ['runInternalMutations', 'Deleted items purge', 'mutation'],
  ])(
    'reports the missing %s permission without adjacent secrets',
    async (action, stage, method) => {
      const cwd = folder()
      const scope = `deployment:functions:${action}`
      const client = {
        setAdminAuth: vi.fn(),
        query: vi.fn(async () => ({
          state: 'ready',
          people: PERSON_KEYS.map((key) => ({ key, avatar_storage_id: 'existing-avatar' })),
        })),
        mutation: vi.fn(),
      }
      client[method].mockRejectedValue(
        new Error(
          `Request included ${DEV_ENV.CONVEX_DEPLOY_KEY}. You do not have permission to perform this operation (${scope}). This is determined by the permissions granted to CONVEX_DEPLOY_KEY. password=neighboring-secret`,
        ),
      )
      const log = vi.fn()
      const error = await runMarketingDemo(['reset', '--dev', '--confirm', 'northstar-labs'], {
        cwd,
        env: DEV_ENV,
        clientFactory: () => client,
        log,
      }).catch((error) => error)
      expect(error.message).toContain(stage)
      expect(error.message).toContain(scope)
      expect(error.message).toContain('Grant this permission')
      expect(error.message).not.toContain(DEV_ENV.CONVEX_DEPLOY_KEY)
      expect(error.message).not.toContain('neighboring-secret')
      expect(log).not.toHaveBeenCalled()
      expect(existsSync(join(cwd, '.local'))).toBe(false)
    },
  )

  it('withholds unrecognized permission names even when they resemble a known scope', async () => {
    const client = {
      setAdminAuth: vi.fn(),
      query: vi.fn(async () => {
        throw new Error(
          'You do not have permission to perform this operation (deployment:functions:runInternalQueries_privateSecret).',
        )
      }),
    }
    const error = await runMarketingDemo(['seed', '--dev'], {
      cwd: folder(),
      env: DEV_ENV,
      clientFactory: () => client,
      log: vi.fn(),
    }).catch((error) => error)
    expect(error.message).toContain('raw server errors are withheld')
    expect(error.message).not.toContain('deployment:functions:')
    expect(error.message).not.toContain('privateSecret')
  })
})
