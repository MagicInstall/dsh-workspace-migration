import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

/**
 * Host-side wiring: the action route plus the token that the Client reads.
 *
 * The Desktop window boots from `dsh-app://` and applies only the structured
 * `webserver/index-inject` rows, so the token must arrive as a row; `tapIndex`
 * never runs on that path.
 */

function harness(webServerOverrides = {}) {
  const routes = []
  const injectionListeners = []
  const injectCalls = []

  const webServer = {
    register(route) {
      routes.push(route)
      return () => {}
    },
    ...webServerOverrides,
  }

  const webCtx = {
    webServer,
    effect(callback) {
      return callback()
    },
    on(event, listener) {
      assert.equal(event, 'webserver/index-inject')
      injectionListeners.push(listener)
      return () => {}
    },
  }

  const ctx = {
    sessionPersistence: { list: async () => [] },
    workspaceRegistry: { list: () => [], get: () => undefined },
    logger: () => ({ info() {}, warn() {} }),
    get() {
      return undefined
    },
    inject(dependencies, callback) {
      injectCalls.push(dependencies)
      callback(webCtx)
    },
  }

  apply(ctx)
  return { routes, injectionListeners, injectCalls }
}

// No `tapIndex` is needed: the route and the injection row are independent.
const { routes, injectionListeners, injectCalls } = harness()

assert.deepEqual(injectCalls, [['webServer']], 'waits for the web server')
assert.equal(routes.length, 1, 'action route registered')
assert.equal(routes[0].kind, 'exact')
assert.equal(routes[0].path, '/plugins/workspace-migration/action')
assert.equal(injectionListeners.length, 1, 'index injection listener registered')

const metaOf = (table) => table.find((row) => row.kind === 'html')?.html ?? ''
const tokenOf = (table) => /name="dsh-workspace-migration-token" content="([^"]+)"/.exec(metaOf(table))?.[1]

// Only the local owner page receives the token and the default target folder.
const ownerTable = []
injectionListeners[0](ownerTable, { principal: { kind: 'owner' } })
assert.equal(ownerTable.length, 2, 'global default target plus token meta')
const defaultRow = ownerTable.find((row) => row.kind === 'global')
assert.equal(defaultRow.name, '__DSH_WORKSPACE_MIGRATION_DEFAULT_TARGET__')
assert.equal(defaultRow.value, join(homedir(), 'Documents', 'deepseek-harness'))
const htmlRow = ownerTable.find((row) => row.kind === 'html')
assert.equal(htmlRow.placement, 'head')
const token = tokenOf(ownerTable)
assert.ok(token, 'token meta present')
assert.ok(metaOf(ownerTable).includes('name="dsh-workspace-migration-route" content="/plugins/workspace-migration/action"'))

for (const peer of [undefined, { principal: { kind: 'share-viewer' } }]) {
  const table = []
  injectionListeners[0](table, peer)
  assert.equal(table.length, 0, 'non-owner pages never receive the action token')
}

// The route rejects a request without the token and accepts the issued one.
const resource = routes[0].resource
const url = 'http://127.0.0.1:1/plugins/workspace-migration/action'
const forbidden = await resource(new Request(url))
assert.equal(forbidden.status, 403)

const badJson = await resource(new Request(`${url}?payload=not-json`, {
  headers: { 'x-workspace-migration-token': token },
}))
assert.equal(badJson.status, 400)
assert.equal((await badJson.json()).error.code, 'BAD_JSON')

const listed = await resource(new Request(`${url}?payload=${encodeURIComponent(JSON.stringify({ action: 'list' }))}`, {
  headers: { 'x-workspace-migration-token': token },
}))
assert.equal(listed.status, 200)
assert.deepEqual(await listed.json(), { workspaces: [] })

// The re-point action reaches the engine, which refuses an unknown workspace.
const unknownRepoint = await resource(new Request(`${url}?payload=${encodeURIComponent(JSON.stringify({ action: 'repoint', workspaceId: 'nope' }))}`, {
  headers: { 'x-workspace-migration-token': token },
}))
assert.equal(unknownRepoint.status, 400)
assert.equal((await unknownRepoint.json()).error.code, 'WORKSPACE_NOT_FOUND')

// The permanent-delete action reaches the engine through the same route; an
// unknown workspace is a workspace error, not an unknown-action error.
const unknownDelete = await resource(new Request(`${url}?payload=${encodeURIComponent(JSON.stringify({ action: 'deleteWorkspace', workspaceId: 'nope' }))}`, {
  headers: { 'x-workspace-migration-token': token },
}))
assert.equal(unknownDelete.status, 400)
assert.equal((await unknownDelete.json()).error.code, 'WORKSPACE_NOT_FOUND')

// A host-plugin reload reuses the token: the Desktop main process keeps serving
// the injection table it collected at boot.
const second = harness()
const secondTable = []
second.injectionListeners[0](secondTable, { principal: { kind: 'owner' } })
assert.equal(tokenOf(secondTable), token)

// The route answers unsupported methods before dispatch.
const method = await resource(new Request(url, { method: 'PUT' }))
assert.equal(method.status, 405)

console.log('index tests passed')
