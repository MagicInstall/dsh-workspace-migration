/**
 * Workspace migration bundle.
 *
 * Host half: one engine that moves a session or a whole workspace between
 * directories, exposed both as an agent tool and as a token-guarded HTTP
 * action for the sidebar. The Client half lives in ./client.js.
 */
import { randomUUID } from 'node:crypto'
import { MigrationEngine, MigrationError } from './lib/engine.js'

export const inject = ['sessionPersistence', 'workspaceRegistry']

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
    log,
  })

  const tools = get('tools')
  if (tools !== undefined && typeof tools.register === 'function') {
    try {
      ctx.effect(() => tools.register({
        name: 'workspace_migrate',
        description: 'Move DSH sessions and workspaces between directories. Use action "list" to read workspace ids and paths; action "session" to move one session into another registered workspace (the session must not be open or running); action "workspace" to move a whole workspace to another directory. The folder itself is moved and the old path is left as a symlink to it, so open sessions keep working.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'session', 'workspace'],
              description: 'list: report workspaces; session: move one session; workspace: move a whole workspace.',
            },
            sessionId: { type: 'string', description: 'Session to move for action "session".' },
            workspaceId: { type: 'string', description: 'Workspace to move for action "workspace", or the target workspace for action "session".' },
            sourcePath: { type: 'string', description: 'Workspace directory to move when workspaceId is unknown, for action "workspace".' },
            targetPath: { type: 'string', description: 'Absolute target directory for action "workspace", or a registered workspace directory for action "session".' },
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
    if (action === 'selftest') return await engine.selftest()
    throw new MigrationError('BAD_REQUEST', `未知 action：${String(action)}`)
  }

  const installRoute = (webCtx) => {
    const webServer = webCtx.webServer
    if (webServer === undefined
      || typeof webServer.register !== 'function'
      || typeof webServer.tapIndex !== 'function') return
    const token = randomUUID()
    const routePath = '/plugins/workspace-migration/action'
    try {
      webCtx.effect(() => webServer.tapIndex((html) => {
        if (html.includes('dsh-workspace-migration-token')) return html
        const head = `<meta name="dsh-workspace-migration-token" content="${token}">`
          + `<meta name="dsh-workspace-migration-route" content="${routePath}">`
        return html.includes('</head>') ? html.replace('</head>', `${head}</head>`) : `${head}${html}`
      }), 'workspace-migration: index token')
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
              || code === 'SYMLINK_CONFLICT'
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
    installRoute({ webServer: get('webServer'), effect: ctx.effect.bind(ctx) })
  }

  log('info', 'ready')
}
