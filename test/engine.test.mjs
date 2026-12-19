import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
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
    this.archived = []
    this.pinned = []
  }

  get archivedSessionIds() { return this.archived }
  get pinnedSessionIds() { return this.pinned }

  async unarchiveSession(sessionId) {
    this.archived = this.archived.filter((id) => id !== sessionId)
  }

  async unpinSession(sessionId) {
    this.pinned = this.pinned.filter((id) => id !== sessionId)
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

/** A projection-cache stand-in with the same in-memory table face as the service. */
class FakeProjectionCache {
  constructor() {
    this.records = new Map()
    const cache = this
    this.table = {
      get: (id) => cache.records.get(id),
      put: async (id, record) => {
        // The real domain clone-checks records; a plain deep copy is enough here.
        cache.records.set(id, structuredClone(record))
      },
      delete: async (id) => cache.records.delete(id),
    }
  }

  /** Seed the cold-list checkpoint a header would have written before the move. */
  seed(header, title) {
    this.records.set(header.id, {
      identity: {
        formatVersion: header.version,
        createdAt: header.createdAt,
        cwd: header.cwd,
        isSeeded: header.isSeeded ?? false,
        inheritedEventCount: 0,
      },
      rows: {
        title: { ver: 1, seq: 2, val: title },
        workingDirectory: { ver: 1, seq: 2, val: header.cwd },
      },
    })
  }
}

/** Write one synthetic current-format session log under the given cwd. */
async function writeSession(persistence, cwd, id = `session-${randomUUID()}`, extraHeader = {}) {
  const dir = join(persistence.root, projectKey(cwd), encodeSegment(id))
  await mkdir(dir, { recursive: true })
  const header = { type: 'session', version: 4, id, createdAt: Date.now(), cwd, isSeeded: false, delegationDepth: 0, ...extraHeader }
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

  const cache = new FakeProjectionCache()
  const engine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: () => undefined, list: () => [] },
    projectionCache: cache,
  })
  cache.seed((await persistence.stat(session)).header, '迁移前的标题')

  // Moving one session rewrites its header, relocates the log, and re-homes membership.
  const moved = await engine.moveSession({ sessionId: session, targetWorkspaceId: dst.id })
  assert.equal(moved.ok, true)
  const after = await persistence.stat(session)
  assert.equal(after.header.cwd, canonicalDst)
  assert.ok(after.location.path.startsWith(join(sessionsRoot, projectKey(canonicalDst))))
  assert.ok(dst.sessionIds.includes(session))
  assert.ok(!src.sessionIds.includes(session))

  // The cold-list checkpoint follows the session: the sidebar reads its title
  // and cwd from this record, not from the log.
  const cachedAfterMove = cache.records.get(session)
  assert.equal(cachedAfterMove.identity.cwd, canonicalDst, 'cache identity names the new cwd')
  assert.equal(cachedAfterMove.rows.title.val, '迁移前的标题', 'the title survives the move')
  assert.equal(cachedAfterMove.rows.workingDirectory.val, canonicalDst, 'the header-derived directory follows')

  // Moving it back restores the original layout.
  await engine.moveSession({ sessionId: session, targetWorkspaceId: src.id })
  const back = await persistence.stat(session)
  assert.equal(back.header.cwd, canonicalSrc)
  assert.ok(back.location.path.startsWith(join(sessionsRoot, projectKey(canonicalSrc))))
  assert.equal(cache.records.get(session).identity.cwd, canonicalSrc)
  assert.equal(cache.records.get(session).rows.workingDirectory.val, canonicalSrc)

  // A session whose cwd belongs to no workspace moves without a source id,
  // keeping the result lossless JSON (no undefined member).
  const orphanDir = join(workspaceRoot, 'orphan')
  await mkdir(orphanDir, { recursive: true })
  const orphanSession = await writeSession(persistence, await realpath(orphanDir))
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const orphanMoved = await engine.moveSession({ sessionId: orphanSession, targetWorkspaceId: dst.id })
  assert.equal(orphanMoved.ok, true)
  assert.equal(Object.hasOwn(orphanMoved.from, 'workspaceId'), false)
  assert.equal((await persistence.stat(orphanSession)).header.cwd, canonicalDst)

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
  cache.seed((await persistence.stat(session)).header, '工作区会话一')
  cache.seed((await persistence.stat(session2)).header, '工作区会话二')
  const beforeCount = registry.list().length
  const movedWorkspace = await engine.moveWorkspace({ workspaceId: src.id, targetPath: join(workspaceRoot, 'renamed') })
  assert.equal(movedWorkspace.ok, true)
  assert.equal(movedWorkspace.movedFiles, true)
  const renamed = await realpath(join(workspaceRoot, 'renamed'))
  const renamedEntity = registry.get(movedWorkspace.workspaceId)
  assert.equal(renamedEntity.path, renamed)
  assert.equal(movedWorkspace.repointed, 2, 'the move rewrote both sessions')
  for (const id of [session, session2]) {
    const snapshot = await persistence.stat(id)
    assert.equal(snapshot.header.cwd, renamed)
    assert.ok(snapshot.location.path.startsWith(join(sessionsRoot, projectKey(renamed))))
    assert.equal(cache.records.get(id).identity.cwd, renamed, 'the cold-list checkpoint follows the workspace move')
    assert.equal(cache.records.get(id).rows.workingDirectory.val, renamed)
  }
  assert.equal(cache.records.get(session).rows.title.val, '工作区会话一')
  assert.equal(cache.records.get(session2).rows.title.val, '工作区会话二')
  assert.equal(await lstat(canonicalSrc).catch(() => undefined), undefined, 'the old path is gone, with no symlink')
  assert.equal(await readFile(join(renamed, 'payload.txt'), 'utf8'), 'payload')
  assert.equal(registry.get(src.id), undefined)
  assert.equal(registry.list().length, beforeCount)
  assert.deepEqual(renamedEntity.sessionIds.sort(), [session, session2].sort())
  assert.equal((await engine.repointWorkspace({ workspaceId: renamedEntity.id })).moved, 0, 'the move already re-pointed every session')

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

  // A pre-created empty target directory is removed and replaced by the source.
  const emptySrcDir = join(workspaceRoot, 'empty-src')
  const emptyTargetDir = join(workspaceRoot, 'empty-target')
  await mkdir(emptySrcDir, { recursive: true })
  await writeFile(join(emptySrcDir, 'payload.txt'), 'payload')
  await mkdir(emptyTargetDir, { recursive: true })
  const canonicalEmptySrc = await realpath(emptySrcDir)
  const emptyWorkspace = await registry.create(canonicalEmptySrc, 'EmptyTarget')
  const intoEmpty = await engine.moveWorkspace({ workspaceId: emptyWorkspace.id, targetPath: emptyTargetDir })
  assert.equal(intoEmpty.ok, true)
  assert.equal(intoEmpty.movedFiles, true)
  assert.equal(await readFile(join(emptyTargetDir, 'payload.txt'), 'utf8'), 'payload')
  assert.equal(await lstat(canonicalEmptySrc).catch(() => undefined), undefined, 'old empty-source path is gone')

  // A workspace move also rewrites sessions recorded in subdirectories, which
  // are not workspace members but whose cwd would otherwise disappear.
  const rpSrcDir = join(workspaceRoot, 'rp-src')
  const rpDstDir = join(workspaceRoot, 'rp-dst')
  await mkdir(join(rpSrcDir, 'pkg'), { recursive: true })
  const rpCanonical = await realpath(rpSrcDir)
  const rpWorkspace = await registry.create(rpCanonical, 'Repoint')
  const rpTop = await writeSession(persistence, rpCanonical)
  const rpNested = await writeSession(persistence, join(rpCanonical, 'pkg'))
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await rpWorkspace.attachSession(rpTop)
  const rpMoved = await engine.moveWorkspace({ workspaceId: rpWorkspace.id, targetPath: rpDstDir })
  const rpEntity = registry.get(rpMoved.workspaceId)
  const rpDst = await realpath(rpDstDir)
  assert.equal(rpMoved.repointed, 2)
  assert.equal((await persistence.stat(rpTop)).header.cwd, rpDst)
  assert.equal((await persistence.stat(rpNested)).header.cwd, join(rpDst, 'pkg'))
  assert.ok((await persistence.stat(rpTop)).location.path.startsWith(join(sessionsRoot, projectKey(rpDst))))
  assert.equal(await lstat(rpCanonical).catch(() => undefined), undefined, 'the old subdirectory tree is gone')
  assert.ok(rpEntity.sessionIds.includes(rpTop))
  assert.ok(!rpEntity.sessionIds.includes(rpNested), 'a subdirectory session is not workspace membership')

  // A session recorded behind a symlink into the moved directory is rewritten
  // through its resolved path, so the old alias cannot dangle.
  const aliasSrcDir = join(workspaceRoot, 'alias-src')
  const aliasLink = join(workspaceRoot, 'alias-link')
  const aliasDstDir = join(workspaceRoot, 'alias-dst')
  await mkdir(aliasSrcDir, { recursive: true })
  const aliasCanonical = await realpath(aliasSrcDir)
  await symlink(aliasCanonical, aliasLink, 'dir')
  const aliasWorkspace = await registry.create(aliasCanonical, 'Alias')
  const aliasSession = await writeSession(persistence, aliasLink)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await aliasWorkspace.attachSession(aliasSession)
  await engine.moveWorkspace({ workspaceId: aliasWorkspace.id, targetPath: aliasDstDir })
  const aliasDst = await realpath(aliasDstDir)
  assert.equal((await persistence.stat(aliasSession)).header.cwd, aliasDst)
  assert.ok((await persistence.stat(aliasSession)).location.path.startsWith(join(sessionsRoot, projectKey(aliasDst))))

  // Repoint repairs sessions an older version left behind: the directory was
  // moved, the old path kept as a symlink, and headers still name the old path.
  const legacySrcDir = join(workspaceRoot, 'legacy-src')
  const legacyDstDir = join(workspaceRoot, 'legacy-dst')
  await mkdir(legacySrcDir, { recursive: true })
  const legacyCanonical = await realpath(legacySrcDir)
  const legacySession = await writeSession(persistence, legacyCanonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const legacyWorkspace = await registry.create(legacyCanonical, 'Legacy')
  await legacyWorkspace.attachSession(legacySession)
  await rename(legacyCanonical, legacyDstDir)
  await symlink(legacyDstDir, legacyCanonical, 'dir')
  const legacyDst = await realpath(legacyDstDir)
  await registry.delete(legacyWorkspace.id)
  const legacyEntity = await registry.create(legacyDst, 'Legacy')
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  cache.seed((await persistence.stat(legacySession)).header, '遗留会话')
  const legacyRepointed = await engine.repointWorkspace({ workspaceId: legacyEntity.id })
  assert.equal(legacyRepointed.moved, 1)
  assert.equal(Object.hasOwn(legacyRepointed, 'oldPath'), false, 'an omitted old path is not reported as undefined')
  assert.equal((await persistence.stat(legacySession)).header.cwd, legacyDst)
  assert.equal(cache.records.get(legacySession).identity.cwd, legacyDst, 'a repair also re-anchors the checkpoint')
  assert.equal(cache.records.get(legacySession).rows.title.val, '遗留会话')
  assert.ok(legacyEntity.sessionIds.includes(legacySession), 'the repaired session is accounted again')

  // The explicit old path repairs a legacy state whose symlink is already gone.
  const legacy2SrcDir = join(workspaceRoot, 'legacy-2-src')
  const legacy2DstDir = join(workspaceRoot, 'legacy-2-dst')
  await mkdir(legacy2SrcDir, { recursive: true })
  const legacy2Canonical = await realpath(legacy2SrcDir)
  const legacy2Session = await writeSession(persistence, legacy2Canonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const legacy2Workspace = await registry.create(legacy2Canonical, 'Legacy2')
  await legacy2Workspace.attachSession(legacy2Session)
  await rename(legacy2Canonical, legacy2DstDir)
  const legacy2Dst = await realpath(legacy2DstDir)
  await registry.delete(legacy2Workspace.id)
  const legacy2Entity = await registry.create(legacy2Dst, 'Legacy2')
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const explicit = await engine.repointWorkspace({ workspaceId: legacy2Entity.id, oldPath: legacy2Canonical })
  assert.equal(explicit.moved, 1)
  assert.equal(explicit.oldPath, legacy2Canonical)
  assert.equal((await persistence.stat(legacy2Session)).header.cwd, legacy2Dst)
  assert.ok(legacy2Entity.sessionIds.includes(legacy2Session))

  // An explicit old path that points somewhere else is refused.
  await assert.rejects(
    engine.repointWorkspace({ workspaceId: legacy2Entity.id, oldPath: workspaceRoot }),
    (error) => error instanceof MigrationError && error.code === 'OLD_PATH_MISMATCH',
  )

  // A live session recorded under the old path refuses the repair untouched.
  const liveSrcDir = join(workspaceRoot, 'live-src')
  const liveDstDir = join(workspaceRoot, 'live-dst')
  await mkdir(liveSrcDir, { recursive: true })
  const liveCanonical = await realpath(liveSrcDir)
  const liveSession = await writeSession(persistence, liveCanonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const liveWorkspace = await registry.create(liveCanonical, 'Live')
  await liveWorkspace.attachSession(liveSession)
  await rename(liveCanonical, liveDstDir)
  const liveDst = await realpath(liveDstDir)
  await registry.delete(liveWorkspace.id)
  const liveEntity = await registry.create(liveDst, 'Live')
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  const repointLiveEngine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: (id) => (id === liveSession ? { header: { cwd: liveCanonical } } : undefined), list: () => [] },
  })
  await assert.rejects(
    repointLiveEngine.repointWorkspace({ workspaceId: liveEntity.id, oldPath: liveCanonical }),
    (error) => error instanceof MigrationError
      && error.code === 'SESSION_ACTIVE'
      && Array.isArray(error.details?.sessions)
      && error.details.sessions.includes(liveSession),
  )
  assert.equal((await persistence.stat(liveSession)).header.cwd, liveCanonical, 'a refused repair leaves the log untouched')

  // A workspace move is refused while any session it accounts for is live.
  const busySrcDir = join(workspaceRoot, 'busy-src')
  const busyTarget = join(workspaceRoot, 'busy-target')
  await mkdir(busySrcDir, { recursive: true })
  const busyCanonical = await realpath(busySrcDir)
  const busyWorkspace = await registry.create(busyCanonical, 'Busy')
  const busySession = await writeSession(persistence, busyCanonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await busyWorkspace.attachSession(busySession)
  const busyEngine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: (id) => (id === busySession ? { header: { cwd: busyCanonical } } : undefined), list: () => [] },
  })
  await assert.rejects(
    busyEngine.moveWorkspace({ workspaceId: busyWorkspace.id, targetPath: busyTarget }),
    (error) => error instanceof MigrationError
      && error.code === 'WORKSPACE_ACTIVE'
      && Array.isArray(error.details?.sessions)
      && error.details.sessions.includes(busySession),
  )
  assert.equal(await lstat(busyTarget).catch(() => undefined), undefined, 'the refused move created no target')
  assert.equal((await lstat(busyCanonical)).isDirectory(), true, 'the source directory was not renamed')

  // A live session in a subdirectory blocks the move too: the whole tree moves.
  const busySubEngine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: () => undefined, list: () => [{ header: { id: 'session-live-sub', cwd: join(busyCanonical, 'sub') } }] },
  })
  await assert.rejects(
    busySubEngine.moveWorkspace({ workspaceId: busyWorkspace.id, targetPath: busyTarget }),
    (error) => error instanceof MigrationError
      && error.code === 'WORKSPACE_ACTIVE'
      && error.details?.sessions?.includes('session-live-sub'),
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

  // Permanently deleting a workspace removes its registration and every
  // session under the directory (subdirectories and parentSession children
  // included), plus their projection checkpoints, archive/pin entries, and
  // the project directory itself with all its files.
  const delDir = join(workspaceRoot, 'delete-src')
  const delOtherDir = join(workspaceRoot, 'delete-other')
  await mkdir(join(delDir, 'pkg'), { recursive: true })
  await mkdir(delOtherDir, { recursive: true })
  const delCanonical = await realpath(delDir)
  const delOther = await realpath(delOtherDir)
  const delWorkspace = await registry.create(delCanonical, 'DeleteMe')
  const delMain = await writeSession(persistence, delCanonical)
  const delNested = await writeSession(persistence, join(delCanonical, 'pkg'))
  const delChild = await writeSession(persistence, delOther, undefined, {
    parentSession: delMain, origin: 'subagent', delegationDepth: 1,
  })
  const keepSession = await writeSession(persistence, delOther)
  await writeFile(join(delDir, 'payload.txt'), 'keep me')
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await delWorkspace.attachSession(delMain)
  registry.archived = [delMain, keepSession]
  registry.pinned = [delMain, keepSession]
  for (const [id, title] of [[delMain, '主会话'], [delNested, '子目录会话'], [delChild, '子代理会话'], [keepSession, '保留会话']]) {
    cache.seed((await persistence.stat(id)).header, title)
  }
  const deletedWorkspace = await engine.deleteWorkspace({ workspaceId: delWorkspace.id })
  assert.equal(deletedWorkspace.ok, true)
  assert.equal(deletedWorkspace.deletedSessions, 3)
  assert.equal(deletedWorkspace.directoryDeleted, true)
  assert.deepEqual(
    [...deletedWorkspace.sessions].sort(),
    [delMain, delNested, delChild].sort(),
    'members, subdirectory sessions and parentSession children all get deleted',
  )
  for (const id of [delMain, delNested, delChild]) {
    assert.equal(await persistence.stat(id), undefined, `deleted session ${id} is no longer listed`)
    assert.equal(cache.records.has(id), false, `projection cache for ${id} is removed`)
  }
  assert.equal(registry.get(delWorkspace.id), undefined, 'workspace registration is removed')
  assert.equal(await lstat(delDir).catch(() => undefined), undefined, 'project directory and its files are removed')
  assert.deepEqual(registry.archivedSessionIds, [keepSession], 'only the deleted sessions leave the archive set')
  assert.deepEqual(registry.pinnedSessionIds, [keepSession], 'only the deleted sessions leave the pin set')
  assert.ok(await persistence.stat(keepSession), 'an unrelated session survives')
  assert.ok(cache.records.has(keepSession), 'its projection cache survives')

  // A live session under the directory refuses the whole delete untouched.
  const delLiveDir = join(workspaceRoot, 'delete-live')
  await mkdir(delLiveDir, { recursive: true })
  const delLiveCanonical = await realpath(delLiveDir)
  const delLiveWorkspace = await registry.create(delLiveCanonical, 'DeleteLive')
  const delLiveSession = await writeSession(persistence, delLiveCanonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await delLiveWorkspace.attachSession(delLiveSession)
  const delLiveEngine = new MigrationEngine({
    persistence,
    registry,
    sessions: { get: (id) => (id === delLiveSession ? { header: { cwd: delLiveCanonical } } : undefined), list: () => [] },
    projectionCache: cache,
  })
  await assert.rejects(
    delLiveEngine.deleteWorkspace({ workspaceId: delLiveWorkspace.id }),
    (error) => error instanceof MigrationError
      && error.code === 'WORKSPACE_ACTIVE'
      && error.details?.sessions?.includes(delLiveSession),
  )
  assert.ok(await persistence.stat(delLiveSession), 'the refused delete leaves its session log alone')
  assert.ok(registry.get(delLiveWorkspace.id), 'the refused delete leaves the workspace registration')

  // A nested registered workspace is a separate owner; the outer delete is refused.
  const delNestDir = join(workspaceRoot, 'delete-nest')
  await mkdir(join(delNestDir, 'inner'), { recursive: true })
  const delNestCanonical = await realpath(delNestDir)
  const delNestWorkspace = await registry.create(delNestCanonical, 'DeleteNest')
  const delNestChildWorkspace = await registry.create(join(delNestCanonical, 'inner'), 'DeleteNestChild')
  const delNestSession = await writeSession(persistence, delNestCanonical)
  await registry.replaceHeaderIndex(await registry.listStoredHeaders())
  await delNestWorkspace.attachSession(delNestSession)
  await assert.rejects(
    engine.deleteWorkspace({ workspaceId: delNestWorkspace.id }),
    (error) => error instanceof MigrationError && error.code === 'NESTED_WORKSPACES',
  )
  assert.ok(await persistence.stat(delNestSession), 'a nested workspace refusal deletes no session there')
  assert.ok(registry.get(delNestWorkspace.id))
  assert.ok(registry.get(delNestChildWorkspace.id))

  // Deleting the nested workspace clears the guard for the outer one: remove
  // the inner workspace first, then the outer workspace can be deleted whole.
  const delNestInner = await engine.deleteWorkspace({ workspaceId: delNestChildWorkspace.id })
  assert.equal(delNestInner.ok, true)
  assert.equal(await lstat(join(delNestDir, 'inner')).catch(() => undefined), undefined)
  assert.ok(await persistence.stat(delNestSession), 'the outer workspace session survives the inner delete')
  assert.ok(registry.get(delNestWorkspace.id), 'the outer workspace registration survives the inner delete')
  const delNestOuter = await engine.deleteWorkspace({ workspaceId: delNestWorkspace.id })
  assert.equal(delNestOuter.ok, true)
  assert.equal(await lstat(delNestDir).catch(() => undefined), undefined)
  assert.equal(await persistence.stat(delNestSession), undefined)
  assert.equal(registry.get(delNestWorkspace.id), undefined)

  // An empty workspace can still be removed; its directory is removed too.
  const emptyDeleteDir = join(workspaceRoot, 'delete-empty')
  await mkdir(emptyDeleteDir, { recursive: true })
  const emptyDeleteWorkspace = await registry.create(await realpath(emptyDeleteDir), 'DeleteEmpty')
  const emptyDeleted = await engine.deleteWorkspace({ workspaceId: emptyDeleteWorkspace.id })
  assert.equal(emptyDeleted.deletedSessions, 0)
  assert.equal(registry.get(emptyDeleteWorkspace.id), undefined)
  assert.equal(await lstat(emptyDeleteDir).catch(() => undefined), undefined)

  console.log('engine tests passed')
} finally {
  await rm(root, { recursive: true, force: true })
}
