/**
 * Workspace and session migration engine.
 *
 * DSH binds a session to a workspace through the immutable `cwd` in its stored
 * header, and the JSONL backend derives the log's project directory from that
 * cwd. There is no supported "move" operation, so this engine performs the
 * move at the storage boundary and then re-teaches the live workspace registry:
 *
 * 1. rewrite the stored header's cwd (preserving the frame layout),
 * 2. relocate the session directory under the new project directory,
 * 3. rebuild the registry's header index from persistence,
 * 4. re-attach the session to the target workspace and detach it from the old
 *    one so the sidebar projection follows.
 *
 * A workspace move does the same for every session whose cwd is that
 * workspace, optionally renaming the project directory itself, then replaces
 * the workspace registration while keeping its title and list position.
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rename, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { exists, prepareRelocatedLog, rewriteLog, writeFileAtomic } from './logfile.js'
import { encodeSegment, isInsideOrEqual, projectKey, relocatedLogPath, rootOfLog } from './paths.js'

/** Stable failure codes surfaced to the tool and the sidebar. */
export class MigrationError extends Error {
  /**
   * @param {string} code - stable machine code.
   * @param {string} message - user-facing explanation.
   * @param {Record<string, unknown>} [details] - optional structured context.
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'MigrationError'
    this.code = code
    this.details = details
  }
}

/**
 * @param {unknown} error - any thrown value.
 * @returns {string} a readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Move sessions and workspaces between directories while keeping DSH's
 * registry, headers, and log locations consistent.
 */
export class MigrationEngine {
  /**
   * @param {{
   *   persistence: { list: Function, stat: Function },
   *   registry: { list: Function, get: Function, create: Function, delete: Function,
   *     insertBefore?: Function, replaceHeaderIndex?: Function, listStoredHeaders?: Function,
   *     resolveByPath?: Function },
   *   sessions?: { get: Function, list: Function },
   *   log?: (level: string, ...args: unknown[]) => void,
   * }} options
   */
  constructor({ persistence, registry, sessions, log }) {
    this.persistence = persistence
    this.registry = registry
    this.sessions = sessions
    this.log = log ?? (() => {})
    this.queue = Promise.resolve()
  }

  /**
   * Serialize mutations: header rewrites and registry updates must not interleave.
   * @template T
   * @param {() => Promise<T>} fn - operation to run alone.
   * @returns {Promise<T>} its result.
   */
  exclusive(fn) {
    const run = this.queue.then(fn, fn)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Workspaces with their current membership, for the agent tool and the UI.
   * @returns {Promise<{ workspaces: Array<Record<string, unknown>> }>}
   */
  async list() {
    const snapshots = await this.persistence.list()
    const counts = new Map()
    for (const snapshot of snapshots) {
      const cwd = snapshot.header?.cwd
      if (typeof cwd !== 'string') continue
      counts.set(cwd, (counts.get(cwd) ?? 0) + 1)
    }
    const workspaces = []
    for (const entity of this.registry.list()) {
      workspaces.push({
        workspaceId: entity.id,
        title: entity.title,
        path: entity.path,
        sessionCount: entity.sessionIds.length,
        storedSessions: counts.get(entity.path) ?? 0,
        exists: await exists(entity.path),
      })
    }
    return { workspaces }
  }

  /**
   * Move one stored session to another registered workspace.
   * @param {{ sessionId: string, targetWorkspaceId?: string, targetPath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  moveSession(input) {
    return this.exclusive(() => this.moveSessionInternal(input))
  }

  /**
   * Move a whole workspace (registration and its sessions) to another directory.
   * @param {{ workspaceId?: string, sourcePath?: string, targetPath: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  moveWorkspace(input) {
    return this.exclusive(() => this.moveWorkspaceInternal(input))
  }

  /**
   * @param {{ sessionId: string, targetWorkspaceId?: string, targetPath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  async moveSessionInternal({ sessionId, targetWorkspaceId, targetPath }) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new MigrationError('BAD_REQUEST', '缺少 sessionId。')
    }
    const snapshot = await this.persistence.stat(sessionId)
    if (snapshot === undefined) {
      throw new MigrationError('SESSION_NOT_FOUND', `找不到会话 ${sessionId}。`)
    }
    if (typeof snapshot.header?.cwd !== 'string') {
      throw new MigrationError('NO_CWD', '该会话没有记录工作目录，无法迁移。')
    }
    if (snapshot.header.origin === 'subagent') {
      throw new MigrationError('SUBAGENT_SESSION', '子智能体会话不能单独迁移，请迁移它的父会话。')
    }
    this.assertIdle(sessionId)
    const target = await this.resolveWorkspace({ targetWorkspaceId, targetPath })
    if (snapshot.header.cwd === target.path) {
      return { ok: true, moved: false, sessionId, to: { workspaceId: target.id, path: target.path } }
    }
    const source = await this.workspaceOfPath(snapshot.header.cwd)

    const moved = await this.moveLog(sessionId, snapshot, target.path)
    try {
      await this.refreshHeaderIndex()
      if (source !== undefined) await source.detachSession(sessionId)
      await target.attachSession(sessionId)
    } catch (error) {
      await this.undoLogMove(sessionId, snapshot.header.cwd).catch((undoError) => {
        this.log('warn', `rollback failed for ${sessionId}: ${messageOf(undoError)}`)
      })
      await this.refreshHeaderIndex().catch(() => {})
      if (source !== undefined) await source.attachSession(sessionId).catch(() => {})
      throw new MigrationError('REGISTRY_FAILED', `会话文件已回滚，但工作区登记失败：${messageOf(error)}`)
    }

    return {
      ok: true,
      moved: true,
      sessionId,
      from: { workspaceId: source?.id, path: snapshot.header.cwd },
      to: { workspaceId: target.id, path: target.path },
      logPath: moved.toPath,
    }
  }

  /**
   * @param {{ workspaceId?: string, sourcePath?: string, targetPath: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  async moveWorkspaceInternal({ workspaceId, sourcePath, targetPath }) {
    if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
      throw new MigrationError('BAD_REQUEST', '目标路径必须是绝对路径。')
    }
    const source = await this.resolveWorkspace({ targetWorkspaceId: workspaceId, targetPath: sourcePath })
    const fromPath = source.path
    const toPath = resolve(targetPath)
    if (toPath === fromPath) {
      throw new MigrationError('SAME_PATH', '目标目录与当前目录相同。')
    }
    if (isInsideOrEqual(toPath, fromPath)) {
      throw new MigrationError('TARGET_INSIDE_SOURCE', '目标目录不能位于当前工作区目录内部。')
    }
    const all = await this.persistence.list()
    const nestedWorkspaces = this.registry.list().filter((entity) =>
      entity.id !== source.id && isInsideOrEqual(entity.path, fromPath))
    if (nestedWorkspaces.length > 0) {
      throw new MigrationError(
        'NESTED_WORKSPACES',
        `该目录内还有其它工作区：${nestedWorkspaces.map((entity) => entity.path).join('、')}。请先迁移它们。`,
      )
    }

    const existingAtTarget = await this.registry.resolveByPath(toPath).catch(() => undefined)
    if (existingAtTarget !== undefined && existingAtTarget.id !== source.id) {
      throw new MigrationError('TARGET_REGISTERED', `目标目录已经是工作区「${existingAtTarget.title}」。`)
    }

    const sourceStat = await this.lstatOrUndefined(fromPath)
    const targetStat = await this.lstatOrUndefined(toPath)
    if (targetStat !== undefined && !targetStat.isDirectory()) {
      throw new MigrationError('TARGET_NOT_DIRECTORY', '目标路径已存在且不是目录。')
    }
    if (targetStat !== undefined) {
      const entries = await readdir(toPath)
      if (entries.length > 0) {
        throw new MigrationError('TARGET_NOT_EMPTY', '目标目录已存在且不是空目录。')
      }
    } else {
      const parentStat = await stat(dirname(toPath)).catch(() => undefined)
      if (parentStat === undefined || !parentStat.isDirectory()) {
        throw new MigrationError('TARGET_PARENT_MISSING', `目标目录的上级目录不存在：${dirname(toPath)}`)
      }
    }

    const journal = { renamed: false, createdWorkspaceId: undefined, symlinkCreated: false }
    try {
      if (sourceStat !== undefined && !sourceStat.isSymbolicLink()) {
        if (!sourceStat.isDirectory()) {
          throw new MigrationError('SOURCE_NOT_DIRECTORY', `工作区路径不是目录：${fromPath}`)
        }
        if (targetStat !== undefined) await rm(toPath, { recursive: false })
        try {
          await rename(fromPath, toPath)
        } catch (error) {
          if (error?.code === 'EXDEV') {
            throw new MigrationError('CROSS_DEVICE', '目标目录在不同的磁盘卷上，无法原子移动；请先把目录移到同一磁盘卷再迁移。')
          }
          throw error
        }
        journal.renamed = true
      } else {
        await mkdir(toPath, { recursive: true })
      }

      const created = await this.registry.create(toPath, source.title)
      if (existingAtTarget !== undefined && created.id === existingAtTarget.id && created.id !== source.id) {
        throw new MigrationError('TARGET_REGISTERED', '目标目录已经是另一个工作区。')
      }
      journal.createdWorkspaceId = created.id
      const canonical = created.path

      // Sessions keep their recorded cwd. The old path becomes a symlink to the
      // new directory, so those cwds (including ones in subdirectories) still
      // resolve, and a running agent's open log handle stays valid.
      const current = await this.lstatOrUndefined(fromPath)
      if (current === undefined) {
        try {
          await symlink(canonical, fromPath, 'dir')
          journal.symlinkCreated = true
        } catch (error) {
          throw new MigrationError('SYMLINK_FAILED', `无法在旧路径创建符号链接：${messageOf(error)}`)
        }
      } else if (current.isSymbolicLink()) {
        const resolved = await realpath(fromPath).catch(() => undefined)
        if (resolved !== canonical) {
          throw new MigrationError('SYMLINK_CONFLICT', `旧路径的符号链接指向 ${resolved ?? '未知'}，不是 ${canonical}。`)
        }
      } else {
        throw new MigrationError('OLD_PATH_OCCUPIED', `旧路径仍被占用：${fromPath}`)
      }

      await this.refreshHeaderIndex()
      const moving = this.workspaceSessions(all, fromPath, canonical)
      const movingIds = new Set(moving)
      const order = [
        ...source.sessionIds.filter((id) => movingIds.has(id)),
        ...moving.filter((id) => !source.sessionIds.includes(id)),
      ]
      for (const id of [...order].reverse()) await created.attachSession(id)
      this.assertAttached(created, order)
      await this.restoreWorkspaceOrder(created.id, source.id)
      await this.registry.delete(source.id)

      return {
        ok: true,
        workspaceId: created.id,
        previousWorkspaceId: source.id,
        title: created.title,
        path: canonical,
        movedFiles: journal.renamed,
        symlink: fromPath,
        sessions: order,
      }
    } catch (error) {
      await this.rollbackWorkspaceMove(journal, source, fromPath, toPath)
      if (error instanceof MigrationError) throw error
      throw new MigrationError('WORKSPACE_MOVE_FAILED', `迁移失败：${messageOf(error)}`)
    }
  }

  /**
   * Stored sessions whose recorded cwd belongs to this workspace before or
   * after the relocation.
   * @param {Array<Record<string, any>>} snapshots - persistence listing.
   * @param {string} fromPath - the previous workspace directory.
   * @param {string} canonical - the new canonical directory.
   * @returns {string[]} session ids.
   */
  workspaceSessions(snapshots, fromPath, canonical) {
    return snapshots
      .filter((snapshot) => snapshot.header?.cwd === fromPath || snapshot.header?.cwd === canonical)
      .map((snapshot) => snapshot.header.id)
  }

  /**
   * Verify every intended session really landed on the target workspace.
   * @param {any} workspace - the new workspace entity.
   * @param {string[]} ids - session ids that should be attached.
   */
  assertAttached(workspace, ids) {
    const missing = ids.filter((id) => !workspace.sessionIds.includes(id))
    if (missing.length > 0) {
      throw new MigrationError(
        'ATTACH_INCOMPLETE',
        `有 ${missing.length} 个会话没有挂接到新工作区（${missing.slice(0, 5).join(', ')}）。`,
      )
    }
  }

  /**
   * Undo a partially completed workspace relocation.
   * @param {{ renamed: boolean, createdWorkspaceId?: string, symlinkCreated: boolean }} journal
   * @param {any} source - the original workspace entity.
   * @param {string} fromPath - original directory.
   * @param {string} toPath - attempted directory.
   */
  async rollbackWorkspaceMove(journal, source, fromPath, toPath) {
    if (journal.createdWorkspaceId !== undefined) {
      await this.registry.delete(journal.createdWorkspaceId).catch((error) => {
        this.log('warn', `rollback could not delete workspace ${journal.createdWorkspaceId}: ${messageOf(error)}`)
      })
    }
    if (journal.symlinkCreated) {
      await rm(fromPath, { recursive: false, force: true }).catch((error) => {
        this.log('warn', `rollback could not remove the symlink: ${messageOf(error)}`)
      })
    }
    if (journal.renamed) {
      await rename(toPath, fromPath).catch((error) => {
        this.log('warn', `rollback could not restore the directory: ${messageOf(error)}`)
      })
    }
    await this.refreshHeaderIndex().catch(() => {})
    for (const id of source.sessionIds) {
      await source.attachSession(id).catch(() => {})
    }
  }

  /**
   * Internal end-to-end check used during development: builds throwaway
   * workspace and session copies, moves them, verifies, then cleans up.
   * @returns {Promise<Record<string, unknown>>}
   */
  selftest() {
    return this.exclusive(() => this.selftestInternal())
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async selftestInternal() {
    const root = join(tmpdir(), `dsh-workspace-migration-selftest-${randomUUID()}`)
    const created = []
    const testIds = []
    const checks = []
    const check = (name, ok, detail) => {
      checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) })
      if (!ok) throw new Error(`selftest failed: ${name}${detail === undefined ? '' : ` (${detail})`}`)
    }
    try {
      const snapshots = await this.persistence.list()
      const candidates = snapshots
        .filter((snapshot) => typeof snapshot.location?.path === 'string')
        .sort((left, right) => (left.sizeBytes ?? 0) - (right.sizeBytes ?? 0))
      if (candidates.length === 0) throw new Error('selftest requires at least one stored session')
      const sample = candidates[0]

      const src = join(root, 'src')
      const dst = join(root, 'dst')
      await mkdir(src, { recursive: true })
      await mkdir(dst, { recursive: true })
      const wsSrc = await this.registry.create(src, 'migration-selftest-src')
      created.push(wsSrc.id)
      const wsDst = await this.registry.create(dst, 'migration-selftest-dst')
      created.push(wsDst.id)

      const firstId = await this.cloneSession(sample, wsSrc.path)
      testIds.push(firstId)
      await wsSrc.attachSession(firstId)
      check('cloned session is attached to the source workspace', wsSrc.sessionIds.includes(firstId))

      await this.moveSessionInternal({ sessionId: firstId, targetWorkspaceId: wsDst.id })
      const afterMove = await this.persistence.stat(firstId)
      check('moved session names the target cwd', afterMove?.header?.cwd === wsDst.path, String(afterMove?.header?.cwd))
      check('moved session log is under the target project directory',
        typeof afterMove?.location?.path === 'string' && afterMove.location.path.includes(projectKey(wsDst.path)))
      check('target workspace accounts for the moved session', wsDst.sessionIds.includes(firstId))
      check('source workspace no longer accounts for it', !wsSrc.sessionIds.includes(firstId))

      const src2 = join(root, 'src2')
      const dst2 = join(root, 'dst2')
      await mkdir(src2, { recursive: true })
      const ws2 = await this.registry.create(src2, 'migration-selftest-ws2')
      created.push(ws2.id)
      const secondId = await this.cloneSession(candidates[Math.min(1, candidates.length - 1)], ws2.path)
      testIds.push(secondId)
      await ws2.attachSession(secondId)
      await writeFileAtomic(join(src2, 'payload.txt'), Buffer.from('payload\n', 'utf8'))

      const movedWorkspace = await this.moveWorkspaceInternal({ workspaceId: ws2.id, targetPath: dst2 })
      const movedEntity = this.registry.get(movedWorkspace.workspaceId)
      check('workspace registration points at the new directory',
        movedEntity?.path === await realpath(dst2), movedEntity?.path)
      const afterWorkspaceMove = await this.persistence.stat(secondId)
      check('session keeps its recorded cwd', afterWorkspaceMove?.header?.cwd === ws2.path, String(afterWorkspaceMove?.header?.cwd))
      check('recorded cwd resolves through the old-path symlink',
        await realpath(afterWorkspaceMove.header.cwd) === movedEntity.path)
      check('old path is now a symlink', (await lstat(ws2.path)).isSymbolicLink())
      check('session is attached to the moved workspace', movedEntity.sessionIds.includes(secondId))
      check('project directory was moved', await exists(join(dst2, 'payload.txt')))
      check('old workspace registration was removed', this.registry.get(ws2.id) === undefined)
      const index = created.indexOf(ws2.id)
      if (index >= 0) created.splice(index, 1)
      created.push(movedWorkspace.workspaceId)

      return { ok: true, checks }
    } finally {
      for (const id of [...created].reverse()) {
        await this.registry.delete(id).catch(() => {})
      }
      for (const id of testIds) {
        const snapshot = await this.persistence.stat(id).catch(() => undefined)
        const logPath = snapshot?.location?.path
        if (typeof logPath === 'string') await rm(dirname(logPath), { recursive: true, force: true }).catch(() => {})
      }
      await rm(root, { recursive: true, force: true }).catch(() => {})
      await this.refreshHeaderIndex().catch(() => {})
    }
  }

  /**
   * Copy one stored session log under a new id and cwd, producing a valid
   * current-format log that persistence can list.
   * @param {Record<string, unknown>} sample - a persistence snapshot.
   * @param {string} cwd - cwd for the copy.
   * @returns {Promise<string>} the new session id.
   */
  async cloneSession(sample, cwd) {
    const logPath = sample.location?.path
    if (typeof logPath !== 'string') throw new Error('sample session has no stored log')
    const id = `session-selftest-${randomUUID()}`
    const targetPath = join(rootOfLog(logPath, dirname), projectKey(cwd), encodeSegment(id), basename(logPath))
    const prepared = await prepareRelocatedLog(logPath, sample.header.id, cwd)
    const header = { ...prepared.header, id, createdAt: Date.now() }
    await writeFileAtomic(targetPath, rewriteLog(prepared.raw, prepared.filename, header))
    return id
  }

  /**
   * Refuse to move a session whose in-memory instance is still live.
   * @param {string} sessionId - the session to check.
   */
  assertIdle(sessionId) {
    const live = this.sessions?.get?.(sessionId)
    if (live !== undefined) {
      throw new MigrationError(
        'SESSION_ACTIVE',
        '该会话仍被 DSH 打开或正在运行，现在迁移会切断它。可以改用“迁移工作区到新目录”（不需要关闭会话），或重启 DSH 后立即迁移这个会话。',
      )
    }
  }

  /** @returns {Array<{ header?: { cwd?: string } }>} live sessions when the store exists. */
  liveSessions() {
    const list = this.sessions?.list?.()
    return Array.isArray(list) ? list : []
  }

  /**
   * Resolve a workspace by id or by its directory path.
   * @param {{ targetWorkspaceId?: string, targetPath?: string }} input
   * @returns {Promise<any>} the workspace entity.
   */
  async resolveWorkspace({ targetWorkspaceId, targetPath }) {
    if (typeof targetWorkspaceId === 'string' && targetWorkspaceId.length > 0) {
      const entity = this.registry.get(targetWorkspaceId)
      if (entity === undefined) throw new MigrationError('WORKSPACE_NOT_FOUND', `找不到工作区 ${targetWorkspaceId}。`)
      return entity
    }
    if (typeof targetPath === 'string' && targetPath.length > 0) {
      const canonical = await realpath(targetPath).catch(() => {
        throw new MigrationError('TARGET_NOT_FOUND', `目录不存在：${targetPath}`)
      })
      const entity = await this.workspaceOfPath(canonical)
      if (entity === undefined) throw new MigrationError('WORKSPACE_NOT_FOUND', `目录不是已登记的工作区：${canonical}`)
      return entity
    }
    throw new MigrationError('BAD_REQUEST', '需要目标工作区 id 或目标目录。')
  }

  /**
   * Find the registered workspace that owns a working directory.
   * @param {string} cwd - recorded session cwd.
   * @returns {Promise<any | undefined>} the owning workspace.
   */
  async workspaceOfPath(cwd) {
    const canonical = await realpath(cwd).catch(() => cwd)
    for (const entity of this.registry.list()) {
      if (entity.path === canonical) return entity
    }
    return undefined
  }

  /**
   * Rewrite a session log's header and relocate its directory.
   * @param {string} sessionId - session to move.
   * @param {{ location?: { path?: string } }} snapshot - persistence snapshot.
   * @param {string} cwd - new working directory.
   * @returns {Promise<{ fromPath: string, toPath: string }>}
   */
  async moveLog(sessionId, snapshot, cwd) {
    const logPath = snapshot.location?.path
    if (typeof logPath !== 'string') {
      throw new MigrationError('LOG_NOT_MATERIALIZED', '该会话还没有落盘日志，无法迁移。')
    }
    const toPath = relocatedLogPath(logPath, cwd, sessionId, dirname, join, basename)
    if (toPath === logPath) return { fromPath: logPath, toPath }
    if (await exists(toPath)) {
      throw new MigrationError('TARGET_LOG_EXISTS', `目标位置已存在同名会话日志：${toPath}`)
    }
    const prepared = await prepareRelocatedLog(logPath, sessionId, cwd)
    await writeFileAtomic(toPath, prepared.bytes)
    try {
      await rm(dirname(logPath), { recursive: true, force: true })
    } catch (error) {
      await rm(dirname(toPath), { recursive: true, force: true }).catch(() => {})
      throw new MigrationError('LOG_MOVE_FAILED', `无法移除旧日志目录：${messageOf(error)}`)
    }
    await this.pruneEmptyProjectDir(dirname(dirname(logPath)))
    return { fromPath: logPath, toPath }
  }

  /**
   * Move a relocated session log back to a working directory.
   * @param {string} sessionId - session to restore.
   * @param {string} cwd - working directory to restore.
   */
  async undoLogMove(sessionId, cwd) {
    const snapshot = await this.persistence.stat(sessionId)
    if (snapshot === undefined) return
    await this.moveLog(sessionId, snapshot, cwd)
  }

  /**
   * Remove a now-empty project directory left behind by a move.
   * @param {string} projectDir - project directory under the persistence root.
   */
  async pruneEmptyProjectDir(projectDir) {
    try {
      const entries = await readdir(projectDir)
      if (entries.length === 0) await rm(projectDir, { recursive: false })
    } catch {
      /* Best effort only. */
    }
  }

  /**
   * Rebuild the registry's canonical-cwd header index from persistence so an
   * attach after a header rewrite validates against the new cwd.
   */
  async refreshHeaderIndex() {
    if (typeof this.registry.replaceHeaderIndex === 'function'
      && typeof this.registry.listStoredHeaders === 'function') {
      await this.registry.replaceHeaderIndex(await this.registry.listStoredHeaders())
    }
  }

  /**
   * Ask the registry to place the replacement next to the removed workspace.
   * @param {string} workspaceId - the new workspace.
   * @param {string} previousId - the removed workspace.
   */
  async restoreWorkspaceOrder(workspaceId, previousId) {
    if (typeof this.registry.insertBefore !== 'function') return
    const order = this.registry.list().map((entity) => entity.id)
    const index = order.indexOf(previousId)
    const before = index >= 0 && index + 1 < order.length ? order[index + 1] : undefined
    await this.registry.insertBefore(workspaceId, before).catch((error) => {
      this.log('warn', `could not restore workspace order: ${messageOf(error)}`)
    })
  }

  /**
   * Stat a path without following a final symlink.
   * @param {string} path - filesystem path.
   * @returns {Promise<import('node:fs').Stats | undefined>} the entry, or undefined when absent.
   */
  async lstatOrUndefined(path) {
    try {
      return await lstat(path)
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
  }

  /**
   * Whether a path is an existing directory.
   * @param {string} path - filesystem path.
   * @returns {Promise<boolean>} true for directories.
   */
  async directoryExists(path) {
    try {
      return (await stat(path)).isDirectory()
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }
}
