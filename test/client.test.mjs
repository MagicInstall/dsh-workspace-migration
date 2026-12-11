import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// --- minimal DOM / module-loader environment -------------------------------
const listeners = []
const documentStub = {
  querySelector: (selector) => ({
    getAttribute: () => (selector.includes('token') ? 'test-token' : '/plugins/workspace-migration/action'),
  }),
  addEventListener: (type, listener) => listeners.push({ type, listener }),
  removeEventListener: () => {},
}
globalThis.document = documentStub
globalThis.window = { location: { href: 'http://127.0.0.1:1/' }, __ModuleLoader__: { load: (definition) => { globalThis.__definition = definition } } }

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: 'fragment',
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useRef: (value) => ({ current: value }),
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('window', 'document', source)(globalThis.window, documentStub)
const definition = globalThis.__definition
assert.equal(definition.id, '@local/workspace-migration')

const plugin = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale', 'contextMenus', 'workspaces', 'uiWorkspace'])

// --- fake client context ----------------------------------------------------
const registrations = []
const slotRegistrations = []
const effects = []
const snapshots = {
  workspaces: [{
    workspaceId: 'ws-a', path: '/a', title: 'Alpha', sessionIds: ['session-1'],
  }, {
    workspaceId: 'ws-b', path: '/b', title: 'Beta', sessionIds: [],
  }],
  sessions: { byId: { 'session-1': { displayTitle: 'First' } } },
}
const localeDictionaries = {}
const ctx = {
  effect: (callback) => {
    effects.push(callback)
    return () => {}
  },
  get: (name) => {
    if (name === 'workspaces') return { list: { getSnapshot: () => ({ items: snapshots.workspaces }) } }
    if (name === 'sessions') return { list: { getSnapshot: () => snapshots.sessions } }
    if (name === 'uiWorkspace') return { pickDirectory: async () => '/picked' }
    return undefined
  },
  locale: {
    register: (ns, dictionaries) => { localeDictionaries[ns] = dictionaries },
    bind: (ns) => (key) => localeDictionaries[ns]?.zh?.[key] ?? key,
  },
  contextMenus: {
    register: (contribution) => {
      registrations.push(contribution)
      return () => {}
    },
  },
  slots: {
    inject: (owner, callback) => {
      slotRegistrations.push(owner)
      callback()
    },
    register: (options) => {
      slotRegistrations.push(options.name)
      return () => {}
    },
  },
}

plugin.apply(ctx)
for (const effect of effects) effect()

assert.ok(localeDictionaries['workspace.migration']?.zh?.['menu.moveWorkspace'], 'Chinese dictionary registered')
assert.ok(localeDictionaries['workspace.migration']?.en?.['menu.moveWorkspace'], 'English dictionary registered')
assert.equal(registrations.length, 2, 'session and workspace contributions registered')
assert.ok(slotRegistrations.includes('shell.overlay'))
assert.ok(listeners.some((entry) => entry.type === 'drop'), 'drag and drop installed')

// The session menu lists only other workspaces.
const sessionContribution = registrations.find((entry) => entry.target === 'session')
const sessionActions = await sessionContribution.resolve({ sessionId: 'session-1', displayTitle: 'First' }, new AbortController().signal)
assert.equal(sessionActions.length, 1)
assert.equal(sessionActions[0].children.length, 1)
assert.equal(sessionActions[0].children[0].id, 'to-ws-b')

// A workspace contribution always offers the relocation dialog entry.
const workspaceContribution = registrations.find((entry) => entry.target === 'workspace')
const workspaceActions = await workspaceContribution.resolve({ workspaceId: 'ws-a', path: '/a', displayTitle: 'Alpha' })
assert.equal(workspaceActions[0].id, 'move-workspace')

// Simulated drop moves the dragged session through the Host route.
let fetched = null
globalThis.fetch = async (url, init) => {
  fetched = { url: String(url), init }
  return { ok: true, status: 200, json: async () => ({ ok: true, moved: true }) }
}
const dropListener = listeners.find((entry) => entry.type === 'drop').listener
const dragEnd = listeners.find((entry) => entry.type === 'dragend').listener
const workspaceRow = {
  getAttribute: () => 'workspace:ws-b',
  style: {},
  closest: () => workspaceRow,
}
const sessionRow = {
  getAttribute: () => 'session:session-1',
  closest: () => sessionRow,
}
const dragStart = listeners.find((entry) => entry.type === 'dragstart').listener
dragStart({ target: sessionRow })
dropListener({
  target: workspaceRow,
  preventDefault() {},
  stopPropagation() {},
  dataTransfer: { dropEffect: '' },
})
await new Promise((resolve) => setTimeout(resolve, 20))
dragEnd()
assert.ok(fetched !== null, 'drop called the Host action route')
assert.equal(new URL(fetched.url).searchParams.get('payload') !== null, true)
assert.equal(JSON.parse(new URL(fetched.url).searchParams.get('payload')).action, 'moveSession')

console.log('client tests passed')
