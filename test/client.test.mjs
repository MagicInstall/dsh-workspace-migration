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
globalThis.__DSH_WORKSPACE_MIGRATION_DEFAULT_TARGET__ = '/Users/test/Documents/deepseek-harness'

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

const IconRightUpOutlineRegular = () => null
const IconTrashOutlineRegular = () => null
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return { IconRightUpOutlineRegular, IconTrashOutlineRegular }
  throw new Error(`unexpected require: ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale', 'contextMenus', 'workspaces', 'uiWorkspace'])

// --- fake client context ----------------------------------------------------
const registrations = []
const slotRegistrations = []
const slotComponents = {}
const iconComponents = {}
const effects = []
const snapshots = {
  workspaces: [{
    workspaceId: 'ws-a', path: '/a', title: 'Alpha', sessionIds: ['session-1'],
  }, {
    workspaceId: 'ws-b', path: '/b', title: 'Beta', sessionIds: [],
  }, {
    workspaceId: 'ws-busy', path: '/busy', title: 'Busy', sessionIds: ['session-busy'],
  }, {
    workspaceId: 'ws-open', path: '/open', title: 'Open', sessionIds: ['session-open'],
  }, {
    workspaceId: 'ws-sub', path: '/sub', title: 'Sub', sessionIds: [],
  }],
  sessions: { byId: {
    'session-1': { displayTitle: 'First', running: false, retainedBy: {} },
    'session-busy': { displayTitle: 'Busy', running: true, retainedBy: {} },
    'session-open': { displayTitle: 'Open', running: false, retainedBy: { mainView: 1 } },
    'session-sub': { displayTitle: 'Sub', running: true, retainedBy: {}, cwd: '/sub/pkg' },
  } },
}
const localeDictionaries = {}
const remoteAccessCalls = []
const remoteAccess = {
  source(kind, id, action) {
    remoteAccessCalls.push(`${kind}/${action}`)
    return { getSnapshot: () => true, subscribe: () => () => {} }
  },
}
const ctx = {
  effect: (callback) => {
    effects.push(callback)
    return () => {}
  },
  get: (name) => {
    if (name === 'workspaces') return { list: { getSnapshot: () => ({ items: snapshots.workspaces }) } }
    if (name === 'sessions') return { list: { getSnapshot: () => snapshots.sessions } }
    if (name === 'uiWorkspace') return { pickDirectory: async () => '/picked' }
    if (name === 'remoteAccess') return remoteAccess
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
    register: (options, component) => {
      slotRegistrations.push(options.name)
      if (options.id !== undefined) slotComponents[options.id] = component
      if (options.name === 'contextMenu.icon') iconComponents[options.key] = component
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
assert.equal(iconComponents['workspace-migration.move'], IconRightUpOutlineRegular, 'move icon registered')
assert.equal(iconComponents['workspace-migration.delete'], IconTrashOutlineRegular, 'delete icon registered')

// The built-in "Delete workspace" and "Archive all sessions" items are hidden
// at their access predicates, while unrelated workspace actions keep their
// normal access answer.
assert.equal(remoteAccess.source('workspace', 'ws-a', 'workspace/delete').getSnapshot(), false)
assert.equal(remoteAccess.source('workspace', 'ws-a', 'workspace/archiveAllSessions').getSnapshot(), false)
assert.equal(remoteAccess.source('workspace', 'ws-a', 'workspace/rename').getSnapshot(), true)
assert.ok(remoteAccessCalls.includes('workspace/workspace/rename'), 'unrelated access lookups still reach the original source')
assert.equal(remoteAccessCalls.includes('workspace/workspace/delete'), false, 'the builtin delete predicate is intercepted')
assert.equal(remoteAccessCalls.includes('workspace/workspace/archiveAllSessions'), false, 'the builtin archive-all predicate is intercepted')

// The session menu lists only other workspaces.
const sessionContribution = registrations.find((entry) => entry.target === 'session')
const sessionActions = await sessionContribution.resolve({ sessionId: 'session-1', displayTitle: 'First' }, new AbortController().signal)
assert.equal(sessionActions.length, 1)
assert.equal(sessionActions[0].children.length, 4)
assert.equal(sessionActions[0].children[0].id, 'to-ws-b')
assert.equal(sessionActions[0].icon?.key, 'workspace-migration.move', 'move-session menu item has an icon')

// A workspace contribution always offers the relocation dialog entry.
const workspaceContribution = registrations.find((entry) => entry.target === 'workspace')
const workspaceActions = await workspaceContribution.resolve({ workspaceId: 'ws-a', path: '/a', displayTitle: 'Alpha' })
assert.equal(workspaceActions[0].id, 'move-workspace')
assert.equal(workspaceActions[0].disabled, false)
assert.equal(workspaceActions[0].icon?.key, 'workspace-migration.move', 'move-workspace menu item has an icon')
assert.equal(workspaceActions.length, 2)
const deleteAction = workspaceActions.find((action) => action.id === 'delete-workspace')
assert.equal(deleteAction.disabled, false)
assert.equal(deleteAction.danger, true)
assert.equal(deleteAction.icon?.key, 'workspace-migration.delete', 'delete-workspace menu item has an icon')
assert.equal(deleteAction.label, localeDictionaries['workspace.migration'].zh['menu.deleteWorkspace'])

// A running session or an open surface disables the workspace move.
const busyActions = await workspaceContribution.resolve({
  workspaceId: 'ws-busy', path: '/busy', displayTitle: 'Busy',
})
assert.equal(busyActions[0].disabled, true)
assert.equal(busyActions[0].label, localeDictionaries['workspace.migration'].zh['menu.moveWorkspaceBusy'])
const busyDelete = busyActions.find((action) => action.id === 'delete-workspace')
assert.equal(busyDelete.disabled, true, 'the destructive action is disabled while the workspace is busy')
assert.equal(busyDelete.label, localeDictionaries['workspace.migration'].zh['menu.deleteWorkspaceBusy'])
const openActions = await workspaceContribution.resolve({
  workspaceId: 'ws-open', path: '/open', displayTitle: 'Open',
})
assert.equal(openActions[0].disabled, true)

// A live session recorded in a workspace subdirectory blocks the move too.
const subActions = await workspaceContribution.resolve({
  workspaceId: 'ws-sub', path: '/sub', displayTitle: 'Sub',
})
assert.equal(subActions[0].disabled, true)

// Opening the dialog prefills the default target folder.
workspaceActions[0].run()
const findElement = (node, predicate) => {
  if (node === null || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const found = findElement(child, predicate)
    if (found !== undefined) return found
  }
  return undefined
}
const dialogTree = slotComponents['workspace-migration-dialog']()
const pathInput = findElement(dialogTree, (element) => element?.props?.type === 'text')
assert.equal(pathInput.props.value, '/Users/test/Documents/deepseek-harness')

// Submitting the dialog replaces it with the post-migration confirmation.
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, path: '/moved/dir', repointed: 2, sessions: ['session-1', 'session-2'] }),
})
pathInput.props.onChange({ target: { value: '/moved/dir' } })
const readyTree = slotComponents['workspace-migration-dialog']()
const confirmText = localeDictionaries['workspace.migration'].zh['dialog.confirm']
const confirmButton = findElement(readyTree, (element) => {
  const children = element?.children
  return typeof element?.props?.onClick === 'function'
    && (children === confirmText || (Array.isArray(children) && children.includes(confirmText)))
})
assert.ok(confirmButton, 'the move button is rendered')
confirmButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
const doneTree = slotComponents['workspace-migration-done']()
const doneText = JSON.stringify(doneTree)
assert.ok(doneText.includes(localeDictionaries['workspace.migration'].zh['done.title']), 'completion dialog shown')
assert.ok(doneText.includes('/moved/dir'), 'completion dialog names the new path')
assert.ok(doneText.includes('2'), 'completion dialog reports the moved session count')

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

// The permanent-delete action opens its own confirmation, naming the session
// count and the directory being deleted too, then dispatches deleteWorkspace
// to the Host route. There is no "keep the directory" option.
deleteAction.run()
const deleteTree = slotComponents['workspace-migration-delete-dialog']()
const deleteText = JSON.stringify(deleteTree)
assert.ok(deleteText.includes(localeDictionaries['workspace.migration'].zh['delete.title']), 'delete dialog shown')
assert.ok(deleteText.includes('Alpha'), 'delete dialog names the workspace')
assert.ok(deleteText.includes('1'), 'delete dialog reports the session count')
assert.ok(deleteText.includes(localeDictionaries['workspace.migration'].zh['delete.warning']), 'delete dialog says the directory is deleted')
assert.equal(findElement(deleteTree, (element) => element?.props?.type === 'checkbox'), undefined, 'there is no directory-removal checkbox')
let deleteFetch = null
globalThis.fetch = async (url, init) => {
  deleteFetch = { url: String(url), init }
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, deletedSessions: 1, sessions: ['session-1'], directoryDeleted: true }),
  }
}
const deleteConfirmText = localeDictionaries['workspace.migration'].zh['delete.confirm']
const deleteConfirmButton = findElement(deleteTree, (element) => {
  const children = element?.children
  return typeof element?.props?.onClick === 'function'
    && (children === deleteConfirmText || (Array.isArray(children) && children.includes(deleteConfirmText)))
})
assert.ok(deleteConfirmButton, 'the permanent-delete button is rendered')
deleteConfirmButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
assert.ok(deleteFetch !== null, 'the delete dialog called the Host action route')
const deletePayload = JSON.parse(new URL(deleteFetch.url).searchParams.get('payload'))
assert.equal(deletePayload.action, 'deleteWorkspace')
assert.equal(deletePayload.workspaceId, 'ws-a')
assert.equal(Object.hasOwn(deletePayload, 'deleteDirectory'), false, 'there is no optional directory flag')
assert.equal(slotComponents['workspace-migration-delete-dialog'](), null, 'delete dialog closes after success')
const afterDeleteToast = slotComponents['workspace-migration-toast']()
assert.ok(JSON.stringify(afterDeleteToast).includes('彻底删除工作区「Alpha」'), 'success toast names the deleted workspace')
assert.ok(JSON.stringify(afterDeleteToast).includes('1'), 'success toast reports the removed session count')
assert.ok(JSON.stringify(afterDeleteToast).includes('并删除了项目目录'), 'success toast says the directory was deleted')

console.log('client tests passed')
