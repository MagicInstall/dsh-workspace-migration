import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { MigrationEngine, MigrationError } from '../lib/engine.js'
import { readStoredLog } from '../lib/logfile.js'
import { encodeSegment, projectKey } from '../lib/paths.js'

const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }
const frame = (text) => zstdCompressSync(Buffer.from(text, 'utf8'), CHECKSUM)

/** A persistence stand-in that scans the real on-disk layout on every read. */
class FakePersistence {
  constructor(root) {
    this.root = root
  }

  async list() {
    const out = []
    for (const project of await readdir(this.root)) {
      if (!project.startsWith('--')) continue
      for (const session of await readdir(join(this.root, project))) {
        const dir = join(this.root, project, session)
        const files = await readdir(dir)
        const file = files.find((name) => name.endsWith('.jsonl.zstd') || name.endsWith('.jsonl'))
        if (file === undefined) continue
        const raw = await readFile(join(dir, file))
        const { header } = readStoredLog(raw, file)
        out.push({ header, sizeBytes: raw.length, location: { kind: 'jsonl', path: join(dir, file) } })
      }
    }
    return out
  }

  async stat(id) {
    return (await this.list()).find((snapshot) => snapshot.header.id === id)
  }
}

/** A workspace registry stand-in with the same observable membership rules. */
class FakeRegistry {
  constructor(persistence) {
    this.persistence = persistence
    this.records = new Map()
    this.order = []
    this.paths = new Map()
    this.headers = new Map()
    this.seq = 0
  }

  entity(id) {
    const registry = this
    const record = this.records.get(id)
    return {
      id,
      get path() { return record.path },
      get title() { return record.title },
      get sessionIds() {
        return record.sessionIds.filter((sessionId) => registry.paths.get(sessionId) === record.path)
      },
      async attachSession(sessionId) {
        if (!record.sessionIds.includes(sessionId)) {
          const header = registry.headers.get(sessionId)
          if (header === undefined) throw new Error(`unknown session ${sessionId}`)
          const cwd = await realpath(header.cwd).catch(() => {
            throw new Error(`cwd does not resolve: ${header.cwd}`)
          })
          if (cwd !== record.path) throw new Error(`cwd ${cwd} is not ${record.path}`)
          registry.paths.set(sessionId, cwd)
        }
        if (!record.sessionIds.includes(sessionId)) record.sessionIds = [sessionId, ...record.sessionIds]
        return this
      },
      async detachSession(sessionId) {
        record.sessionIds = record.sessionIds.filter((candidate) => candidate !== sessionId)
      },
    }
  }

  list() {
    return this.order.map((id) => this.entity(id))
  }

  get(id) {
    return this.records.has(id) ? this.entity(id) : undefined
  }

  async create(path, title) {
    const canonical = await realpath(path)
    for (const [id, record] of this.records) {
      if (record.path === canonical) return this.entity(id)
    }
    const id = `ws-${++this.seq}-${randomUUID().slice(0, 4)}`
    this.records.set(id, { path: canonical, title: title ?? canonical, sessionIds: [] })
    this.order.unshift(id)
    return this.entity(id)
  }

  async delete(id) {
    if (!this.records.has(id)) return false
    this.records.delete(id)
    this.order = this.order.filter((candidate) => candidate !== id)
    return true
  }

  async insertBefore(id, beforeId) {
    if (!this.records.has(id)) throw new Error(`unknown workspace ${id}`)
    const without = this.order.filter((candidate) => candidate !== id)
    const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
    this.order = [...without.slice(0, at), id, ...without.slice(at)]
    return this.order
  }

  async listStoredHeaders() {
    return (await this.persistence.list()).map((snapshot) => snapshot.header)
  }

  async replaceHeaderIndex(headers) {
    this.headers.clear()
    this.paths.clear()
    for (const header of headers) {
      this.headers.set(header.id, header)
      if (typeof header.cwd !== 'string') continue
      try {
        this.paths.set(header.id, await realpath(header.cwd))
      } catch {
        /* missing cwd stays unindexed */
      }
    }
  }

  async resolveByPath(path) {
    const canonical = await realpath(path)
    for (const [id, record] of this.records) {
      if (record.path === canonical) return this.entity(id)
    }
    return undefined
  }
}

/** Write one synthetic current-format session log under the given cwd. */
async function writeSession(persistence, cwd, id = `session-${randomUUID()}`) {
  const dir = join(persistence.root, projectKey(cwd), encodeSegment(id))
  await mkdir(dir, { recursive: true })
  const header = { type: 'session', version: 4, id, createdAt: Date.now(), cwd, isSeeded: false, delegationDepth: 0 }
  const body = [
    '{"type":"turn/start","seq":0,"time":1,"data":{"turn":1}}',
    '{"type":"turn/end","seq":1,"time":2,"data":{"turn":1,"reason":"completed"}}',
  ]
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([frame(`${JSON.stringify(header)}\n`), ...body.map((line) => frame(`${line}\n`))]))
  return id
}

const root = await mkdtemp(join(tmpdir(), 'wm-engine-'))
try {
  const sessionsRoot = join(root, 'sessions')
  await mkdir(sessionsRoot, { recursive: true })
  const persistence = new FakePersistence(sessionsRoot)
  const registry = new FakeRegistry(persistence)
  const workspaceRoot = join(root, 'projects')
  const srcDir = join(workspaceRoot, 'src')
  const dstDir = join(workspaceRoot, 'dst')
  const src2 = join(workspaceRoot, 'src2')
  await mkdir(srcDir, { recursive: true })
  await mkdir(dstDir, { recursive: true })
  await mkdir(src2, { recursive: true })

  const src = await registry.create(srcDir, 'Source')
  const dst = await registry.create(dstDir, 'Destination')
  const canonicalSrc = await realpath(srcDir)
  const canonicalDst = await realpath(dstDir)
  const session = await writeSession(persistence, canonicalSrc)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await src.attachSession(session)

  const engine = new MigrationEngine({ persistence, registry, sessions: { get: () => undefined, list: () => [] } })

  // Moving one session rewrites its header, relocates the log, and re-homes membership.
  const moved = await engine.moveSession({ sessionId: session, targetWorkspaceId: dst.id })
  assert.equal(moved.ok, true)
  const after = await persistence.stat(session)
  assert.equal(after.header.cwd, canonicalDst)
  assert.ok(after.location.path.startsWith(join(sessionsRoot, projectKey(canonicalDst))))
  assert.ok(dst.sessionIds.includes(session))
  assert.ok(!src.sessionIds.includes(session))

  // Moving it back restores the original layout.
  await engine.moveSession({ sessionId: session, targetWorkspaceId: src.id })
  const back = await persistence.stat(session)
  assert.equal(back.header.cwd, canonicalSrc)
  assert.ok(back.location.path.startsWith(join(sessionsRoot, projectKey(canonicalSrc))))

  // A live session is refused before any file is touched.
  const liveEngine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: (id) => (id === session ? { header: { cwd: canonicalSrc } } : undefined), list: () => [] },
  })
  await assert.rejects(
    liveEngine.moveSession({ sessionId: session, targetWorkspaceId: dst.id }),
    (error) => error instanceof MigrationError && error.code === 'SESSION_ACTIVE',
  )

  // Moving a whole workspace renames its directory, rewrites every session, and replaces the registration.
  const session2 = await writeSession(persistence, canonicalSrc, `session-${randomUUID()}`)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await src.attachSession(session2)
  await writeFile(join(srcDir, 'payload.txt'), 'payload')
  const beforeCount = registry.list().length
  const movedWorkspace = await engine.moveWorkspace({ workspaceId: src.id, targetPath: join(workspaceRoot, 'renamed') })
  assert.equal(movedWorkspace.ok, true)
  assert.equal(movedWorkspace.movedFiles, true)
  const renamed = await realpath(join(workspaceRoot, 'renamed'))
  const renamedEntity = registry.get(movedWorkspace.workspaceId)
  assert.equal(renamedEntity.path, renamed)
  assert.equal((await persistence.stat(session)).header.cwd, canonicalSrc)
  assert.equal((await persistence.stat(session2)).header.cwd, canonicalSrc)
  assert.equal(await realpath(canonicalSrc), renamed, 'old path resolves to the new directory')
  assert.equal((await lstat(canonicalSrc)).isSymbolicLink(), true, 'old path is a symlink')
  assert.equal(await readFile(join(renamed, 'payload.txt'), 'utf8'), 'payload')
  assert.equal(registry.get(src.id), undefined)
  assert.equal(registry.list().length, beforeCount)
  assert.deepEqual(renamedEntity.sessionIds.sort(), [session, session2].sort())

  // Nested workspaces are refused before touching the disk.
  const nestedParent = join(workspaceRoot, 'nested')
  const nestedChild = join(nestedParent, 'child')
  await mkdir(nestedChild, { recursive: true })
  const parentWorkspace = await registry.create(nestedParent, 'Parent')
  await registry.create(nestedChild, 'Child')
  await assert.rejects(
    engine.moveWorkspace({ workspaceId: parentWorkspace.id, targetPath: join(workspaceRoot, 'nested-moved') }),
    (error) => error instanceof MigrationError && error.code === 'NESTED_WORKSPACES',
  )

  // A non-empty target is refused.
  const occupied = join(workspaceRoot, 'occupied')
  await mkdir(occupied, { recursive: true })
  await writeFile(join(occupied, 'keep.txt'), 'keep')
  await assert.rejects(
    engine.moveWorkspace({ workspaceId: renamedEntity.id, targetPath: occupied }),
    (error) => error instanceof MigrationError && error.code === 'TARGET_NOT_EMPTY',
  )

  // Registry failure after the file move rolls the log back.
  const flakySrcDir = join(workspaceRoot, 'flaky-src')
  const flakyDstDir = join(workspaceRoot, 'flaky-dst')
  await mkdir(flakySrcDir, { recursive: true })
  await mkdir(flakyDstDir, { recursive: true })
  const flaky = new FakeRegistry(persistence)
  const flakySrc = await flaky.create(flakySrcDir, 'FlakySource')
  const flakyDst = await flaky.create(flakyDstDir, 'FlakyDst')
  await flaky.replaceHeaderIndex(await flaky.listStoredHeaders())
  const flakySession = await writeSession(persistence, await realpath(flakySrcDir))
  await flaky.replaceHeaderIndex(await flaky.listStoredHeaders())
  await flakySrc.attachSession(flakySession)
  flaky.entity = ((original) => (id) => {
    const entity = original.call(flaky, id)
    if (id === flakyDst.id) entity.attachSession = async () => { throw new Error('registry exploded') }
    return entity
  })(flaky.entity)
  const flakyEngine = new MigrationEngine({ persistence, registry: flaky, sessions: { get: () => undefined, list: () => [] } })
  await assert.rejects(flakyEngine.moveSession({ sessionId: flakySession, targetWorkspaceId: flakyDst.id }))
  const rolledBack = await persistence.stat(flakySession)
  assert.equal(rolledBack.header.cwd, await realpath(flakySrcDir))
  assert.ok(flakySrc.sessionIds.includes(flakySession))

  console.log('engine tests passed')
} finally {
  await rm(root, { recursive: true, force: true })
}
