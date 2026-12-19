/**
 * Workspace migration bundle.
 *
 * Host half: one engine that moves a session or a whole workspace between
 * directories and re-points sessions left behind at an old path, exposed both
 * as an agent tool and as a token-guarded HTTP action for the sidebar. The
 * Client half lives in ./client.js.
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MigrationEngine, MigrationError } from './lib/engine.js'

export const inject = ['sessionPersistence', 'workspaceRegistry']

/** Folder suggested in the migration dialog before the user picks another one. */
const DEFAULT_TARGET_DIR = join(homedir(), 'Documents', 'deepseek-harness')

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  let logger
  try {
    logger = typeof ctx.logger === 'function' ? ctx.logger('workspace-migration') : undefined
  } catch {
    logger = undefined
  }
  /** @param {string} level @param {...unknown} args */
  const log = (level, ...args) => {
    const method = logger !== undefined && typeof logger[level] === 'function'
      ? logger[level].bind(logger)
      : (typeof console[level] === 'function' ? console[level].bind(console) : console.log)
    method('[workspace-migration]', ...args)
  }

  const get = (name) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    } catch {
      return undefined
    }
  }

  const engine = new MigrationEngine({
    persistence: ctx.sessionPersistence,
    registry: ctx.workspaceRegistry,
    sessions: get('sessions'),
    // The sidebar lists cold sessions from the persisted projection cache; a
    // moved header binds that record to a new cwd, so the engine re-anchors it.
    projectionCache: () => get('sessionProjectionCache'),
    log,
  })

  /** Tell every connected client that the session summaries just removed are gone. */
  const announceDeletedSessions = (result) => {
    if (!Array.isArray(result?.sessions) || typeof ctx.emit !== 'function') return result
    for (const sessionId of result.sessions) {
      try {
        ctx.emit('api-session/removed', sessionId)
      } catch (error) {
        log('warn', `could not announce removed session ${sessionId}: ${error?.message ?? String(error)}`)
      }
    }
    return result
  }

  const tools = get('tools')
  if (tools !== undefined && typeof tools.register === 'function') {
    try {
      ctx.effect(() => tools.register({
        name: 'workspace_migrate',
        description: 'Move or permanently delete DSH sessions and workspaces. Use action "list" to read workspace ids and paths; action "session" to move one session into another registered workspace; action "workspace" to move a whole workspace to another directory (the folder moves and every session recorded under the old path is rewritten to the new one, leaving no symlink); action "repoint" to repair sessions left at an old path by an older version; action "deleteWorkspace" to permanently delete one workspace record, all session logs recorded under its directory (including subdirectories and delegated children), and the project directory with all its files. An opened session stays live until Harness restarts: if any target session was opened, restart Harness first. Deleting cannot be undone.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'session', 'workspace', 'repoint', 'deleteWorkspace'],
              description: 'list: report workspaces; session: move one session; workspace: move a whole workspace; repoint: rewrite sessions recorded under an old path to the workspace directory; deleteWorkspace: permanently delete a workspace, its session records and its project directory and files.',
            },
            sessionId: { type: 'string', description: 'Session to move for action "session".' },
            workspaceId: { type: 'string', description: 'Workspace to move for action "workspace", the target workspace for action "session", the workspace whose sessions are re-pointed for action "repoint", or the workspace to permanently delete for action "deleteWorkspace".' },
            sourcePath: { type: 'string', description: 'Workspace directory when workspaceId is unknown, for action "workspace" or "deleteWorkspace".' },
            targetPath: { type: 'string', description: 'Absolute target directory for action "workspace", a registered workspace directory for action "session", or the workspace directory for action "repoint".' },
            oldPath: { type: 'string', description: 'Old directory recorded by the sessions to re-point, for action "repoint"; omit to follow the old-path symlink instead.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          const action = args?.action
          if (action === 'list') return await engine.list()
          if (action === 'session') {
            return await engine.moveSession({
              sessionId: args?.sessionId,
              targetWorkspaceId: args?.workspaceId,
              targetPath: args?.targetPath,
            })
          }
          if (action === 'workspace') {
            return await engine.moveWorkspace({
              workspaceId: args?.workspaceId,
              sourcePath: args?.sourcePath,
              targetPath: args?.targetPath,
            })
          }
          if (action === 'repoint') {
            return await engine.repointWorkspace({
              workspaceId: args?.workspaceId,
              targetPath: args?.targetPath,
              oldPath: args?.oldPath,
            })
          }
          if (action === 'deleteWorkspace') {
            return announceDeletedSessions(await engine.deleteWorkspace({
              workspaceId: args?.workspaceId,
              sourcePath: args?.sourcePath,
            }))
          }
          throw new MigrationError('BAD_REQUEST', `未知 action：${String(action)}`)
        },
      }), 'workspace-migration: tool')
    } catch (error) {
      log('warn', `could not register workspace_migrate: ${error?.message ?? String(error)}`)
    }
  }

  /** @param {Record<string, unknown>} body */
  const dispatch = async (body) => {
    const action = body?.action
    if (action === 'list') return await engine.list()
    if (action === 'moveSession') {
      return await engine.moveSession({
        sessionId: body?.sessionId,
        targetWorkspaceId: body?.targetWorkspaceId,
        targetPath: body?.targetPath,
      })
    }
    if (action === 'moveWorkspace') {
      return await engine.moveWorkspace({
        workspaceId: body?.workspaceId,
        sourcePath: body?.sourcePath,
        targetPath: body?.targetPath,
      })
    }
    if (action === 'repoint') {
      return await engine.repointWorkspace({
        workspaceId: body?.workspaceId,
        targetPath: body?.targetPath,
        oldPath: body?.oldPath,
      })
    }
    if (action === 'deleteWorkspace') {
      return announceDeletedSessions(await engine.deleteWorkspace({
        workspaceId: body?.workspaceId,
        sourcePath: body?.sourcePath,
      }))
    }
    if (action === 'selftest') return await engine.selftest()
    throw new MigrationError('BAD_REQUEST', `未知 action：${String(action)}`)
  }

  const installRoute = (webCtx) => {
    const webServer = webCtx.webServer
    if (webServer === undefined || typeof webServer.register !== 'function') return
    // Reuse one token across host-plugin reloads: the Desktop main process
    // caches the boot injection rows and keeps serving that same table to a
    // reloaded page, so a fresh token per apply would invalidate it.
    const tokenKey = Symbol.for('dsh-workspace-migration.token')
    const token = globalThis[tokenKey] ??= randomUUID()
    const routePath = '/plugins/workspace-migration/action'
    const head = `<meta name="dsh-workspace-migration-token" content="${token}">`
      + `<meta name="dsh-workspace-migration-route" content="${routePath}">`
    try {
      // The Desktop window boots from `dsh-app://` and applies only the
      // structured `webserver/index-inject` rows, never `tapIndex`; push the
      // token as a row so both Desktop and HTTP pages carry it. Only the local
      // owner receives the privileged action token: a share-viewer page must
      // not be able to drive migrations.
      if (typeof webCtx.on === 'function') {
        webCtx.effect(() => webCtx.on('webserver/index-inject', (table, peer) => {
          if (peer?.principal?.kind !== 'owner') return
          table.push({
            kind: 'global',
            name: '__DSH_WORKSPACE_MIGRATION_DEFAULT_TARGET__',
            value: DEFAULT_TARGET_DIR,
          })
          table.push({ kind: 'html', placement: 'head', html: head })
        }), 'workspace-migration: index injection')
      }
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: routePath,
        resource: async (request) => {
          const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
            status,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
          if (request.method !== 'GET' && request.method !== 'POST') {
            return json({ ok: false, error: { code: 'METHOD', message: 'GET only' } }, 405)
          }
          if (request.headers.get('x-workspace-migration-token') !== token) {
            return json({ ok: false, error: { code: 'FORBIDDEN', message: 'forbidden' } }, 403)
          }
          let body
          try {
            if (request.method === 'GET') {
              const payload = new URL(request.url).searchParams.get('payload')
              body = payload === null ? undefined : JSON.parse(payload)
            } else {
              body = await request.json()
            }
          } catch {
            return json({ ok: false, error: { code: 'BAD_JSON', message: 'invalid JSON payload' } }, 400)
          }
          try {
            return json(await dispatch(body))
          } catch (error) {
            const code = error instanceof MigrationError ? error.code : 'FAILED'
            const message = error?.message ?? String(error)
            log('warn', `${String(body?.action)} failed: ${code}: ${message}`)
            const conflict = code === 'SESSION_ACTIVE'
              || code === 'WORKSPACE_ACTIVE'
              || code === 'TARGET_NOT_EMPTY'
              || code === 'TARGET_REGISTERED'
              || code === 'TARGET_LOG_EXISTS'
              || code === 'SOURCE_OCCUPIED'
            return json({ ok: false, error: { code, message, details: error?.details } }, conflict ? 409 : 400)
          }
        },
      }), 'workspace-migration: action route')
    } catch (error) {
      log('warn', `could not register the action route: ${error?.message ?? String(error)}`)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      installRoute(webCtx)
    })
  } else {
    installRoute({
      webServer: get('webServer'),
      effect: ctx.effect.bind(ctx),
      on: typeof ctx.on === 'function' ? ctx.on.bind(ctx) : undefined,
    })
  }

  log('info', 'ready')
}
