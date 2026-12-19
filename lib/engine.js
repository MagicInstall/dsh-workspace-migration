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
 * A workspace move does the same for every stored session recorded under the
 * old directory: it renames the directory, rewrites each header cwd and
 * relocates its log, then replaces the workspace registration while keeping
 * the title and list position. It requires every one of those sessions to be
 * closed, because their log files are replaced; no symlink is left behind.
 *
 * `repointWorkspace` is the repair path for workspaces migrated by older
 * versions: it rewrites sessions still recorded under an old directory, named
 * explicitly or reached through the old-path symlink.
 *
 * Every move also re-points the session's persisted projection checkpoint
 * (the sidebar's zero-I/O list source) at the new cwd. The checkpoint is bound
 * to the header identity, cwd included, so without this the cold session list
 * would treat the record as unrelated and show no title until the session is
 * opened once.
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rename, rm, rmdir, stat } from 'node:fs/promises'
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
   *   projectionCache?: object | (() => object | undefined),
   *   log?: (level: string, ...args: unknown[]) => void,
   * }} options
   */
  constructor({ persistence, registry, sessions, projectionCache, log }) {
    this.persistence = persistence
    this.registry = registry
    this.sessions = sessions
    this.projectionCache = projectionCache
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
   * Move a whole workspace (registration and its sessions) to another
   * directory. Every session the workspace accounts for must be closed.
   * @param {{ workspaceId?: string, sourcePath?: string, targetPath: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  moveWorkspace(input) {
    return this.exclusive(() => this.moveWorkspaceInternal(input))
  }

  /**
   * Permanently delete one workspace and everything it created in DSH: its
   * registration, every session recorded under its directory (subdirectories
   * included), the matching session logs, projection checkpoints, archive and
   * pin entries, and the project directory itself with all its files.
   * @param {{ workspaceId?: string, sourcePath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  deleteWorkspace(input) {
    return this.exclusive(() => this.deleteWorkspaceInternal(input))
  }

  /**
   * Rewrite sessions recorded under an old directory so they name the
   * workspace's canonical directory instead.
   * @param {{ workspaceId?: string, targetPath?: string, oldPath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  repointWorkspace(input) {
    return this.exclusive(() => this.repointWorkspaceInternal(input))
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

    await this.repointCachedIdentity(sessionId, snapshot.header, target.path)

    return {
      ok: true,
      moved: true,
      sessionId,
      from: {
        ...(source === undefined ? {} : { workspaceId: source.id }),
        path: snapshot.header.cwd,
      },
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
    const all = await this.persistence.list()
    // Every stored session under the old directory gets its log replaced, so
    // none of them may be open: a live session holds a write handle and keeps
    // its old cwd in memory.
    const live = await this.liveSessionsUnder(fromPath, source.sessionIds)
    if (live.length > 0) {
      throw new MigrationError(
        'WORKSPACE_ACTIVE',
        `该工作区目录下还有 ${live.length} 个会话处于打开或运行状态。请先重启 Harness 后再迁移。`,
        { sessions: live },
      )
    }
    const toPath = resolve(targetPath)
    if (toPath === fromPath) {
      throw new MigrationError('SAME_PATH', '目标目录与当前目录相同。')
    }
    if (isInsideOrEqual(toPath, fromPath)) {
      throw new MigrationError('TARGET_INSIDE_SOURCE', '目标目录不能位于当前工作区目录内部。')
    }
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

    // Sessions recorded under the old directory, kept in sync by suffix so a
    // session in a subdirectory lands in the same relative place. A legacy
    // session recorded behind a symlink into the directory is matched through
    // its resolved path and rewritten onto the new one as well.
    const candidates = []
    for (const snapshot of all) {
      const id = snapshot.header?.id
      const cwd = snapshot.header?.cwd
      if (typeof id !== 'string' || typeof cwd !== 'string') continue
      let suffix
      if (isInsideOrEqual(cwd, fromPath)) {
        suffix = cwd === fromPath ? '' : cwd.slice(fromPath.length + 1)
      } else {
        const resolved = await realpath(cwd).catch(() => undefined)
        if (resolved === undefined || !isInsideOrEqual(resolved, fromPath)) continue
        suffix = resolved === fromPath ? '' : resolved.slice(fromPath.length + 1)
      }
      candidates.push({ sessionId: id, snapshot, suffix })
    }

    const journal = { renamed: false, createdWorkspaceId: undefined, rewritten: [] }
    try {
      if (sourceStat !== undefined && !sourceStat.isSymbolicLink()) {
        if (!sourceStat.isDirectory()) {
          throw new MigrationError('SOURCE_NOT_DIRECTORY', `工作区路径不是目录：${fromPath}`)
        }
        if (targetStat !== undefined) {
          // `rm` refuses directories even when empty (EISDIR); an empty target
          // directory must be removed with `rmdir` before the rename.
          try {
            await rmdir(toPath)
          } catch (error) {
            if (error?.code === 'ENOENT') {
              // Already gone; the rename below creates it.
            } else if (error?.code === 'ENOTEMPTY' || error?.code === 'EEXIST') {
              throw new MigrationError('TARGET_NOT_EMPTY', '目标目录已存在且不是空目录。')
            } else {
              throw error
            }
          }
        }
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

      // Rewrite every session onto its new path and move the log with it.
      for (const candidate of candidates) {
        const to = candidate.suffix === '' ? canonical : join(canonical, candidate.suffix)
        const logPath = candidate.snapshot.location?.path
        if (typeof logPath === 'string'
          && relocatedLogPath(logPath, to, candidate.sessionId, dirname, join, basename) === logPath) continue
        await this.moveLog(candidate.sessionId, candidate.snapshot, to)
        journal.rewritten.push({ sessionId: candidate.sessionId, from: candidate.snapshot.header.cwd })
      }

      const members = candidates
        .filter((candidate) => candidate.suffix === '')
        .map((candidate) => candidate.sessionId)
      const memberSet = new Set(members)
      const order = [
        ...source.sessionIds.filter((id) => memberSet.has(id)),
        ...members.filter((id) => !source.sessionIds.includes(id)),
      ]
      await this.refreshHeaderIndex()
      for (const id of [...order].reverse()) await created.attachSession(id)
      this.assertAttached(created, order)
      await this.restoreWorkspaceOrder(created.id, source.id)
      await this.registry.delete(source.id)

      // The registry swap is complete and irreversible now: refresh each
      // session's cold-list checkpoint so titles survive the move.
      for (const candidate of candidates) {
        const to = candidate.suffix === '' ? canonical : join(canonical, candidate.suffix)
        await this.repointCachedIdentity(candidate.sessionId, candidate.snapshot.header, to)
      }

      return {
        ok: true,
        workspaceId: created.id,
        previousWorkspaceId: source.id,
        title: created.title,
        path: canonical,
        movedFiles: journal.renamed,
        sessions: order,
        repointed: journal.rewritten.length,
      }
    } catch (error) {
      await this.rollbackWorkspaceMove(journal, source, fromPath, toPath)
      if (error instanceof MigrationError) throw error
      throw new MigrationError('WORKSPACE_MOVE_FAILED', messageOf(error))
    }
  }

  /**
   * Delete the workspace record, the DSH-owned data of everything stored under
   * its directory, and the directory itself with every file in it. This is the
   * "as if this workspace had never been created" delete, not the built-in
   * unregister-only action.
   *
   * The session set follows the workspace directory (canonical path, a legacy
   * symlink spelling, or a subdirectory), its recorded members, and the
   * parentSession lineage of those sessions. The lineage pass keeps a
   * subagent/side/rewind child from being left behind when its cwd differs.
   *
   * This is a destructive operation with no undo: every precondition is
   * checked before the first log directory is removed. The workspace record is
   * removed last so a partially failed delete can be retried.
   * @param {{ workspaceId?: string, sourcePath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  async deleteWorkspaceInternal({ workspaceId, sourcePath }) {
    const workspace = await this.resolveWorkspace({ targetWorkspaceId: workspaceId, targetPath: sourcePath })
    if (dirname(workspace.path) === workspace.path) {
      throw new MigrationError('REFUSE_DELETE_ROOT', '不能彻底删除文件系统根目录。')
    }
    const directoryInfo = await this.lstatOrUndefined(workspace.path)
    if (directoryInfo !== undefined && !directoryInfo.isDirectory()) {
      throw new MigrationError(
        'WORKSPACE_DIRECTORY_NOT_DIRECTORY',
        `工作区路径不是普通目录，拒绝删除：${workspace.path}`,
      )
    }
    const nestedWorkspaces = this.registry.list().filter((entity) =>
      entity.id !== workspace.id && isInsideOrEqual(entity.path, workspace.path))
    if (nestedWorkspaces.length > 0) {
      throw new MigrationError(
        'NESTED_WORKSPACES',
        `该目录内还有其它工作区：${nestedWorkspaces.map((entity) => entity.path).join('、')}。请先迁移或删除它们。`,
      )
    }

    const all = await this.persistence.list()
    const snapshots = new Map()
    for (const snapshot of all) {
      const id = snapshot?.header?.id
      if (typeof id === 'string') snapshots.set(id, snapshot)
    }
    const ids = new Set(workspace.sessionIds)
    for (const snapshot of all) {
      const id = snapshot?.header?.id
      const cwd = snapshot?.header?.cwd
      if (typeof id !== 'string' || typeof cwd !== 'string') continue
      if (isInsideOrEqual(cwd, workspace.path)) {
        ids.add(id)
        continue
      }
      const resolved = await realpath(cwd).catch(() => undefined)
      if (resolved !== undefined && isInsideOrEqual(resolved, workspace.path)) ids.add(id)
    }
    // A delegated child may have its own cwd. Follow the recorded parent link
    // so deleting a parent does not leave an orphan session log behind.
    let grew = true
    while (grew) {
      grew = false
      for (const snapshot of all) {
        const id = snapshot?.header?.id
        const parent = snapshot?.header?.parentSession
        if (typeof id !== 'string' || typeof parent !== 'string') continue
        if (!ids.has(id) && ids.has(parent)) {
          ids.add(id)
          grew = true
        }
      }
    }

    const live = new Set(await this.liveSessionsUnder(workspace.path, workspace.sessionIds))
    for (const id of ids) {
      if (this.sessions?.get?.(id) !== undefined) live.add(id)
    }
    if (live.size > 0) {
      throw new MigrationError(
        'WORKSPACE_ACTIVE',
        `该工作区目录下还有 ${live.size} 个会话处于打开或运行状态。请先重启 Harness 后立即删除。`,
        { sessions: [...live] },
      )
    }

    const targets = []
    for (const id of ids) {
      const snapshot = snapshots.get(id)
      if (snapshot === undefined) continue
      if (typeof snapshot.location?.path !== 'string') {
        throw new MigrationError(
          'LOG_NOT_MATERIALIZED',
          `会话 ${id} 还没有落盘日志，无法彻底删除。本次没有删除任何内容。`,
        )
      }
      targets.push({ id, snapshot })
    }

    const warnings = []
    const warn = (message) => {
      warnings.push(message)
      this.log('warn', message)
    }

    // Archive/pin are registry-global sets outside the workspace record. Their
    // removal is idempotent and does not depend on the log still existing.
    for (const id of ids) {
      for (const [method, label] of [['unarchiveSession', '归档'], ['unpinSession', '置顶']]) {
        if (typeof this.registry[method] !== 'function') continue
        try {
          await this.registry[method](id)
        } catch (error) {
          warn(`could not clear ${label} entry for ${id}: ${messageOf(error)}`)
        }
      }
    }

    const removed = []
    const projectDirs = new Set()
    try {
      for (const target of targets) {
        await rm(dirname(target.snapshot.location.path), { recursive: true, force: true })
        removed.push(target.id)
        projectDirs.add(dirname(dirname(target.snapshot.location.path)))
      }
    } catch (error) {
      throw new MigrationError(
        'WORKSPACE_DELETE_FAILED',
        `删除会话 ${targets[removed.length]?.id ?? ''} 的日志失败：${messageOf(error)}。已删除 ${removed.length} 个会话，工作区记录未删除。`,
        { deleted: removed, remaining: targets.slice(removed.length).map((target) => target.id) },
      )
    }

    for (const target of targets) {
      let service
      try {
        service = typeof this.projectionCache === 'function' ? this.projectionCache() : this.projectionCache
      } catch (error) {
        warn(`projection cache unavailable for ${target.id}: ${messageOf(error)}`)
        continue
      }
      const table = service?.table
      if (table === undefined || typeof table.delete !== 'function') {
        if (service !== undefined && service !== null) warn(`projection cache has no delete for ${target.id}`)
        continue
      }
      try {
        await table.delete(target.id)
      } catch (error) {
        warn(`could not delete the projection cache for ${target.id}: ${messageOf(error)}`)
      }
    }

    try {
      await rm(workspace.path, { recursive: true, force: true })
    } catch (error) {
      throw new MigrationError(
        'WORKSPACE_DIRECTORY_DELETE_FAILED',
        `已删除会话记录，但删除工作区目录失败：${messageOf(error)}。工作区登记尚未删除，可重试。`,
        { deleted: removed, remaining: [] },
      )
    }

    await this.registry.delete(workspace.id)
    await this.refreshHeaderIndex()
    for (const projectDir of projectDirs) await this.pruneEmptyProjectDir(projectDir)

    return {
      ok: true,
      workspaceId: workspace.id,
      title: workspace.title,
      path: workspace.path,
      sessions: targets.map((target) => target.id),
      deletedSessions: targets.length,
      directoryDeleted: true,
      ...(warnings.length === 0 ? {} : { warnings }),
    }
  }

  /**
   * Live sessions whose recorded cwd belongs to a directory about to move.
   * @param {string} directory - the directory being moved.
   * @param {string[]} memberIds - sessions the workspace itself accounts for.
   * @returns {string[]} live session ids.
   */
  async liveSessionsUnder(directory, memberIds) {
    const live = new Set()
    const list = typeof this.sessions?.list === 'function' ? this.sessions.list() : []
    for (const session of Array.isArray(list) ? list : []) {
      const cwd = session?.header?.cwd
      const id = session?.header?.id
      if (typeof cwd !== 'string' || typeof id !== 'string') continue
      if (isInsideOrEqual(cwd, directory)) {
        live.add(id)
        continue
      }
      const resolved = await realpath(cwd).catch(() => undefined)
      if (resolved !== undefined && isInsideOrEqual(resolved, directory)) live.add(id)
    }
    for (const id of memberIds) {
      if (this.sessions?.get?.(id) !== undefined) live.add(id)
    }
    return [...live]
  }

  /**
   * Re-point every stored session that still records a cwd under `oldPath`
   * (or, without one, every cwd that resolves into the workspace) at the
   * workspace's canonical directory.
   *
   * Each candidate gets its header cwd rewritten and its log relocated under
   * the new project directory, exactly like a single-session move. Unlike a
   * workspace move this cannot tolerate a live session — the log is replaced —
   * so the whole batch is refused when any candidate is open or running.
   * @param {{ workspaceId?: string, targetPath?: string, oldPath?: string }} input
   * @returns {Promise<Record<string, unknown>>}
   */
  async repointWorkspaceInternal({ workspaceId, targetPath, oldPath }) {
    const workspace = await this.resolveWorkspace({ targetWorkspaceId: workspaceId, targetPath })
    let oldBase
    if (oldPath !== undefined) {
      if (typeof oldPath !== 'string' || oldPath.length === 0 || !isAbsolute(oldPath)) {
        throw new MigrationError('BAD_REQUEST', '旧路径必须是绝对路径。')
      }
      oldBase = resolve(oldPath)
      const resolved = await realpath(oldBase).catch(() => undefined)
      if (resolved !== undefined && resolved !== workspace.path) {
        throw new MigrationError(
          'OLD_PATH_MISMATCH',
          `旧路径 ${oldBase} 指向 ${resolved}，不是工作区 ${workspace.path}。`,
        )
      }
    }

    const plan = []
    for (const snapshot of await this.persistence.list()) {
      const id = snapshot.header?.id
      const cwd = snapshot.header?.cwd
      if (typeof id !== 'string' || typeof cwd !== 'string') continue
      const to = await this.repointTarget(cwd, workspace.path, oldBase)
      if (to === undefined || to === cwd) continue
      const logPath = snapshot.location?.path
      if (typeof logPath === 'string'
        && relocatedLogPath(logPath, to, id, dirname, join, basename) === logPath) continue
      plan.push({ sessionId: id, snapshot, from: cwd, to })
    }

    const live = plan.filter((entry) => this.sessions?.get?.(entry.sessionId) !== undefined)
    if (live.length > 0) {
      throw new MigrationError(
        'SESSION_ACTIVE',
        `有 ${live.length} 个会话仍被 DSH 打开或正在运行，改指会切断它们。请先重启 Harness，并在重新打开它们之前执行。`,
        { sessions: live.map((entry) => entry.sessionId) },
      )
    }

    if (plan.length === 0) {
      return { ok: true, moved: 0, workspaceId: workspace.id, path: workspace.path, sessions: [] }
    }

    const applied = []
    try {
      for (const entry of plan) {
        await this.moveLog(entry.sessionId, entry.snapshot, entry.to)
        applied.push(entry)
      }
      await this.refreshHeaderIndex()
      // A session recorded at a path that no longer resolved may have been
      // pruned from the account; re-attach it now that its cwd is canonical.
      for (const entry of plan) {
        if (entry.to !== workspace.path) continue
        if (!workspace.sessionIds.includes(entry.sessionId)) await workspace.attachSession(entry.sessionId)
      }
    } catch (error) {
      for (const entry of [...applied].reverse()) {
        await this.undoLogMove(entry.sessionId, entry.from).catch((undoError) => {
          this.log('warn', `repoint rollback failed for ${entry.sessionId}: ${messageOf(undoError)}`)
        })
      }
      await this.refreshHeaderIndex().catch(() => {})
      throw new MigrationError('REPOINT_FAILED', messageOf(error))
    }

    for (const entry of plan) {
      await this.repointCachedIdentity(entry.sessionId, entry.snapshot.header, entry.to)
    }

    return {
      ok: true,
      moved: plan.length,
      workspaceId: workspace.id,
      path: workspace.path,
      ...(oldBase === undefined ? {} : { oldPath: oldBase }),
      sessions: plan.map((entry) => ({ sessionId: entry.sessionId, from: entry.from, to: entry.to })),
    }
  }

  /**
   * The canonical cwd a recorded one should become, or undefined when it is
   * not part of this workspace.
   *
   * With an explicit old base, the recorded string is mapped by prefix (so a
   * session recorded in `old/pkg` lands in `<workspace>/pkg` even after the
   * old path is gone). Without one, the recorded cwd is resolved through the
   * filesystem, which follows the old-path symlink.
   * @param {string} cwd - recorded header cwd.
   * @param {string} workspacePath - canonical workspace directory.
   * @param {string | undefined} oldBase - explicit old directory, when given.
   * @returns {Promise<string | undefined>} the new cwd.
   */
  async repointTarget(cwd, workspacePath, oldBase) {
    if (oldBase !== undefined) {
      if (!isInsideOrEqual(cwd, oldBase)) return undefined
      return cwd === oldBase ? workspacePath : join(workspacePath, cwd.slice(oldBase.length + 1))
    }
    if (cwd === workspacePath) return undefined
    const resolved = await realpath(cwd).catch(() => undefined)
    if (resolved === undefined) return undefined
    if (resolved === workspacePath) return workspacePath
    return isInsideOrEqual(resolved, workspacePath) ? resolved : undefined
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
   * Undo a partially completed workspace relocation: move rewritten logs back,
   * drop the replacement registration, then restore the directory.
   * @param {{ renamed: boolean, createdWorkspaceId?: string, rewritten: Array<{ sessionId: string, from: string }> }} journal
   * @param {any} source - the original workspace entity.
   * @param {string} fromPath - original directory.
   * @param {string} toPath - attempted directory.
   */
  async rollbackWorkspaceMove(journal, source, fromPath, toPath) {
    for (const entry of [...journal.rewritten].reverse()) {
      await this.undoLogMove(entry.sessionId, entry.from).catch((error) => {
        this.log('warn', `rollback could not restore log ${entry.sessionId}: ${messageOf(error)}`)
      })
    }
    if (journal.createdWorkspaceId !== undefined) {
      await this.registry.delete(journal.createdWorkspaceId).catch((error) => {
        this.log('warn', `rollback could not delete workspace ${journal.createdWorkspaceId}: ${messageOf(error)}`)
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
      check('session now names the new workspace directory',
        afterWorkspaceMove?.header?.cwd === movedEntity.path, String(afterWorkspaceMove?.header?.cwd))
      check('session log moved to the new project directory',
        typeof afterWorkspaceMove?.location?.path === 'string'
        && afterWorkspaceMove.location.path.includes(projectKey(movedEntity.path)))
      check('old path no longer exists', await exists(ws2.path) === false)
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
        '该会话仍被 DSH 打开或正在运行，现在迁移会切断它。请先重启 Harness 后立即迁移这个会话。',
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
   * Re-anchor a session's persisted projection checkpoint on its new cwd.
   *
   * A cold sidebar row gets its title and other summary values from
   * `sessionProjectionCache`, whose record is accepted only when its identity
   * (`formatVersion`, `createdAt`, `cwd`, `isSeeded`) matches the stored
   * header. Rewriting the header's cwd without this step leaves the record
   * unrelated, so the moved session shows as untitled until it is opened and
   * folded again. The rows stay valid for the same log: only the identity's
   * cwd and the header-derived working directory change.
   *
   * The cache is disposable derived data and the service exposes no
   * identity-rewrite operation, so this walks its in-memory table directly
   * (the table write is durable and goes through the domain's write chain).
   * Any failure is reported at warn level and never fails the migration.
   * @param {string} sessionId - relocated session.
   * @param {{ cwd?: string, version?: number, createdAt?: number, isSeeded?: boolean }} header
   *   the stored header the log was moved away from.
   * @param {string} toCwd - new recorded cwd.
   * @returns {Promise<'updated'|'unchanged'|'absent'|'mismatch'|'unavailable'>} what happened.
   */
  async repointCachedIdentity(sessionId, header, toCwd) {
    const fromCwd = header?.cwd
    if (typeof fromCwd !== 'string' || fromCwd === toCwd) return 'unchanged'
    let service
    try {
      service = typeof this.projectionCache === 'function' ? this.projectionCache() : this.projectionCache
    } catch (error) {
      this.log('warn', `projection cache unavailable for ${sessionId}: ${messageOf(error)}`)
      return 'unavailable'
    }
    // A composition without the projection cache has no cold-list hints to fix.
    if (service === undefined || service === null) return 'unavailable'
    const table = service.table
    if (table === undefined || typeof table.get !== 'function' || typeof table.put !== 'function') {
      this.log('warn', `projection cache has no readable table; ${sessionId} keeps its old title until reopened`)
      return 'unavailable'
    }
    let record
    try {
      record = table.get(sessionId)
    } catch (error) {
      this.log('warn', `could not read the projection cache for ${sessionId}: ${messageOf(error)}`)
      return 'unavailable'
    }
    if (record === undefined || record === null) return 'absent'
    const identity = record.identity
    if (identity === undefined || identity === null) return 'mismatch'
    if (identity.cwd !== fromCwd
      || identity.createdAt !== header.createdAt
      || (identity.isSeeded ?? false) !== (header.isSeeded ?? false)
      || (identity.formatVersion !== undefined && identity.formatVersion !== header.version)) {
      return 'mismatch'
    }
    const next = structuredClone(record)
    next.identity = { ...next.identity, cwd: toCwd }
    const workingDirectory = next.rows?.workingDirectory
    if (workingDirectory !== undefined && workingDirectory !== null && workingDirectory.val === fromCwd) {
      next.rows.workingDirectory = { ...workingDirectory, val: toCwd }
    }
    try {
      await table.put(sessionId, next)
    } catch (error) {
      this.log('warn', `could not re-anchor the projection cache for ${sessionId}: ${messageOf(error)}`)
      return 'unavailable'
    }
    return 'updated'
  }

  /**
   * Remove a now-empty project directory left behind by a move.
   * @param {string} projectDir - project directory under the persistence root.
   */
  async pruneEmptyProjectDir(projectDir) {
    try {
      const entries = await readdir(projectDir)
      if (entries.length === 0) await rmdir(projectDir)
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
