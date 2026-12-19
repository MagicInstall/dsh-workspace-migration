window.__ModuleLoader__.load({
  id: '@local/workspace-migration',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { IconRightUpOutlineRegular, IconTrashOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives/client')

    const NS = 'workspace.migration'
    const zh = {
      'menu.moveSession': '迁移到工作区',
      'menu.moveWorkspace': '迁移工作区到新目录',
      'menu.moveWorkspaceBusy': '迁移工作区到新目录（需先重启 Harness）',
      'menu.deleteWorkspace': '彻底删除工作区',
      'menu.deleteWorkspaceBusy': '彻底删除工作区（需先重启 Harness）',
      'menu.empty': '没有其它工作区',
      'dialog.title': '迁移工作区',
      'dialog.desc': '把「{title}」整个工作区迁移到新目录：移动文件夹、把工作区登记指向新路径，并把原有会话记录改到新路径。',
      'dialog.sessions': '{n} 个会话',
      'dialog.currentPath': '当前目录',
      'dialog.pathLabel': '新目录',
      'dialog.pathPlaceholder': '例如 /Users/you/Projects/new-folder',
      'dialog.pathRequired': '请填写新目录的绝对路径。',
      'dialog.pick': '选择目录…',
      'dialog.note': '目录会移动到新位置，会话记录也会一并改到新路径，旧路径不再保留。迁移前请重启 Harness；目标目录必须不存在或为空。',
      'dialog.hint': '该目录内不能还有其它已登记的工作区。若要迁移单个会话，请用会话右键菜单。',
      'dialog.cancel': '取消',
      'dialog.confirm': '迁移',
      'dialog.working': '正在迁移…',
      'dialog.failed': '迁移失败：{message}',
      'done.title': '迁移完成',
      'done.workspace': '工作区「{title}」已迁移到 {path}。',
      'done.sessions': '已一并迁移 {n} 个会话记录，标题与历史都保留。',
      'done.sessionsZero': '工作区登记已更新。',
      'done.noRestart': '会话标题和工作区登记已即时更新，无需重启 DSH。',
      'done.reloadHint': '如果侧栏或会话信息仍显示旧内容，重新加载页面即可刷新。',
      'done.reload': '重新加载页面',
      'done.later': '稍后',
      'delete.title': '彻底删除工作区',
      'delete.desc': '将永久删除工作区「{title}」在本机的登记、该目录下（含子目录）的 {n} 个会话记录，并删除项目目录及其全部文件。',
      'delete.warning': '项目目录及其中所有文件都会被永久删除，无法恢复。',
      'delete.hint': 'DSH 自带的「删除工作区」菜单项已由这个彻底删除入口取代。',
      'delete.confirm': '彻底删除',
      'delete.working': '正在删除…',
      'delete.failed': '删除失败：{message}',
      'toast.movedSession': '已把「{title}」迁移到「{workspace}」',
      'toast.undo': '撤销',
      'toast.undone': '已撤销迁移',
      'toast.undoFailed': '撤销失败：{message}',
      'toast.failed': '迁移失败：{message}',
      'toast.noToken': '迁移服务尚未就绪：请刷新页面；若仍失败，请重启 DSH 后重试。',
      'toast.workspaceBusy': '该目录下还有会话处于打开或运行状态，请先重启 Harness 再迁移。',
      'toast.deleteBusy': '该目录下还有会话处于打开或运行状态，请先重启 Harness 再彻底删除。',
      'toast.workspaceDeleted': '已彻底删除工作区「{title}」：移除了 {n} 个会话记录，并删除了项目目录及其中的文件。',
      'toast.workspaceDeletedZero': '已彻底删除工作区「{title}」及其项目目录。',
      'toast.dragHint': '拖到上方的工作区标题即可迁移会话',
    }
    const en = {
      'menu.moveSession': 'Move to workspace',
      'menu.moveWorkspace': 'Move workspace to a new folder',
      'menu.moveWorkspaceBusy': 'Move workspace to a new folder (restart Harness first)',
      'menu.deleteWorkspace': 'Delete workspace permanently',
      'menu.deleteWorkspaceBusy': 'Delete workspace permanently (restart Harness first)',
      'menu.empty': 'No other workspaces',
      'dialog.title': 'Move workspace',
      'dialog.desc': 'Move the whole workspace “{title}” to a new folder: the folder moves, the registration points at the new path, and its session records are rewritten with it.',
      'dialog.sessions': '{n} sessions',
      'dialog.currentPath': 'Current folder',
      'dialog.pathLabel': 'New folder',
      'dialog.pathPlaceholder': 'e.g. /Users/you/Projects/new-folder',
      'dialog.pathRequired': 'Enter an absolute path for the new folder.',
      'dialog.pick': 'Choose folder…',
      'dialog.note': 'The folder moves to the new location and every session record is rewritten with it; the old path is not kept. Restart Harness before moving; the target must be absent or empty.',
      'dialog.hint': 'The folder must not contain other registered workspaces. To move a single session, use its context menu.',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Move',
      'dialog.working': 'Moving…',
      'dialog.failed': 'Move failed: {message}',
      'done.title': 'Workspace moved',
      'done.workspace': 'Workspace “{title}” is now at {path}.',
      'done.sessions': 'Moved {n} session records with their titles and history.',
      'done.sessionsZero': 'The workspace registration is updated.',
      'done.noRestart': 'Session titles and the workspace registration are already updated; no DSH restart is needed.',
      'done.reloadHint': 'If the sidebar or session details still show old values, reload the page.',
      'done.reload': 'Reload page',
      'done.later': 'Later',
      'delete.title': 'Delete workspace permanently',
      'delete.desc': 'This permanently deletes the local registration of workspace “{title}”, {n} session record(s) under its directory (including subdirectories), and the project directory with all its files.',
      'delete.warning': 'The project directory and every file in it will be permanently deleted. This cannot be undone.',
      'delete.hint': 'DSH’s built-in “Delete workspace” menu item is replaced by this permanent delete action.',
      'delete.confirm': 'Delete permanently',
      'delete.working': 'Deleting…',
      'delete.failed': 'Delete failed: {message}',
      'toast.movedSession': 'Moved “{title}” to “{workspace}”',
      'toast.undo': 'Undo',
      'toast.undone': 'Move undone',
      'toast.undoFailed': 'Undo failed: {message}',
      'toast.failed': 'Move failed: {message}',
      'toast.noToken': 'The migration service is not ready. Refresh the page; if it still fails, restart DSH.',
      'toast.workspaceBusy': 'Sessions under this folder are open or running. Restart Harness before moving it.',
      'toast.deleteBusy': 'Sessions under this folder are open or running. Restart Harness before deleting it permanently.',
      'toast.workspaceDeleted': 'Permanently deleted workspace “{title}”: {n} session record(s) removed, and the project directory and its files deleted.',
      'toast.workspaceDeletedZero': 'Permanently deleted the workspace “{title}” and its project directory.',
      'toast.dragHint': 'Drop on a workspace header above to move a session',
    }

    const store = {
      state: { dialog: null, deleteDialog: null, completion: null, toast: null },
      listeners: new Set(),
      set(patch) {
        this.state = { ...this.state, ...patch }
        for (const listener of [...this.listeners]) listener()
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }
    const subscribe = (listener) => store.subscribe(listener)
    const getSnapshot = () => store.state
    const useStore = () => React.useSyncExternalStore(subscribe, getSnapshot)

    let translateFn = (key) => key
    const t = (key, vars) => {
      let text = translateFn(key)
      if (vars !== undefined) {
        for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value))
      }
      return text
    }

    let services = null
    let token
    let defaultTarget = ''
    let route = '/plugins/workspace-migration/action'
    const meta = (name) => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? undefined

    function workspaceItems() {
      try {
        const snapshot = services?.workspaces?.list?.getSnapshot?.()
        return Array.isArray(snapshot?.items) ? snapshot.items : []
      } catch {
        return []
      }
    }

    function workspaceLabel(workspace) {
      return workspace.title?.trim() ? workspace.title : workspace.path
    }

    function shortPath(path) {
      const parts = String(path).split('/').filter(Boolean)
      return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
    }

    function workspaceOfSession(sessionId) {
      return workspaceItems().find((workspace) => Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId))
    }

    /** Sessions the Host would delete with this workspace: its members and anything recorded under its directory. */
    function workspaceSessionCount(workspaceId) {
      const workspace = workspaceItems().find((item) => item.workspaceId === workspaceId)
      if (workspace === undefined) return 0
      const ids = new Set(Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [])
      const root = typeof workspace.path === 'string' ? workspace.path : ''
      if (root !== '') {
        const byId = services?.sessions?.list?.getSnapshot?.()?.byId ?? {}
        for (const [id, row] of Object.entries(byId)) {
          const cwd = row?.cwd
          if (typeof cwd === 'string' && (cwd === root || cwd.startsWith(`${root}/`))) ids.add(id)
        }
      }
      return ids.size
    }

    /** Whether the session row shows an agent still running or a surface holding it open. */
    function rowInUse(row) {
      if (row === undefined || row === null) return false
      if (row.running === true) return true
      const retained = row.retainedBy
      if (retained === undefined || retained === null) return false
      for (const count of Object.values(retained)) if (typeof count === 'number' && count > 0) return true
      return false
    }

    /**
     * A workspace may move only while every session recorded under its
     * directory is closed: the migration rewrites their logs, which are
     * unreadable while a session holds one open.
     */
    function workspaceInUse(workspaceId) {
      const workspace = workspaceItems().find((item) => item.workspaceId === workspaceId)
      if (workspace === undefined) return false
      const byId = services?.sessions?.list?.getSnapshot?.()?.byId ?? {}
      const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
      for (const id of ids) if (rowInUse(byId[id])) return true
      const root = typeof workspace.path === 'string' ? workspace.path : ''
      if (root === '') return false
      for (const row of Object.values(byId)) {
        if (!rowInUse(row)) continue
        const cwd = row?.cwd
        if (typeof cwd === 'string' && (cwd === root || cwd.startsWith(`${root}/`))) return true
      }
      return false
    }

    async function callHost(body) {
      if (token === undefined) throw new Error(t('toast.noToken'))
      const url = new URL(route, window.location.href)
      url.searchParams.set('payload', JSON.stringify(body))
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'x-workspace-migration-token': token },
        cache: 'no-store',
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        /* handled below */
      }
      if (!response.ok || payload?.ok !== true) {
        throw new Error(payload?.error?.message ?? `HTTP ${response.status}`)
      }
      return payload
    }

    function showToast(text, action) {
      store.set({ toast: { id: Date.now() + Math.random(), text, action } })
    }

    /**
     * Pull the Host-authoritative list again after a move. The session rows and
     * their titles come from the projection cache the Host just re-anchored, so
     * this avoids a full page reload in the common case.
     */
    function refreshSessionList() {
      try {
        void services?.sessions?.refresh?.()?.catch?.(() => {})
      } catch {
        /* A missing or busy list service only leaves the old snapshot in place. */
      }
    }

    async function moveSession(sessionId, title, target) {
      const source = workspaceOfSession(sessionId)
      try {
        const result = await callHost({ action: 'moveSession', sessionId, targetWorkspaceId: target.workspaceId })
        if (result.moved === false) return
        refreshSessionList()
        const undo = source === undefined || source.workspaceId === target.workspaceId
          ? undefined
          : {
            label: t('toast.undo'),
            run: async () => {
              try {
                await callHost({ action: 'moveSession', sessionId, targetWorkspaceId: source.workspaceId })
                showToast(t('toast.undone'))
              } catch (error) {
                showToast(t('toast.undoFailed', { message: error?.message ?? String(error) }))
              }
            },
          }
        showToast(t('toast.movedSession', { title, workspace: workspaceLabel(target) }), undo)
      } catch (error) {
        showToast(t('toast.failed', { message: error?.message ?? String(error) }))
      }
    }

    function openWorkspaceDialog(target) {
      store.set({
        completion: null,
        dialog: {
          workspaceId: target.workspaceId,
          title: target.displayTitle ?? target.title ?? target.workspaceId,
          path: target.path,
          targetPath: defaultTarget,
          busy: false,
          error: null,
          sessions: 0,
        },
      })
    }

    function openDeleteDialog(target) {
      store.set({
        completion: null,
        deleteDialog: {
          workspaceId: target.workspaceId,
          title: target.displayTitle ?? target.title ?? target.workspaceId,
          path: target.path,
          sessions: workspaceSessionCount(target.workspaceId),
          busy: false,
          error: null,
        },
      })
    }

    async function pickDirectory() {
      try {
        const ui = services?.uiWorkspace
        if (ui === undefined || typeof ui.pickDirectory !== 'function') return
        const path = await ui.pickDirectory()
        if (typeof path === 'string' && path.length > 0) {
          store.set({ dialog: { ...store.state.dialog, targetPath: path, error: null } })
        }
      } catch (error) {
        store.set({ dialog: { ...store.state.dialog, error: String(error?.message ?? error) } })
      }
    }

    async function submitWorkspaceMove() {
      const dialog = store.state.dialog
      if (dialog === null || dialog.busy) return
      if (dialog.targetPath.trim() === '') {
        store.set({ dialog: { ...dialog, error: t('dialog.pathRequired') } })
        return
      }
      store.set({ dialog: { ...dialog, busy: true, error: null } })
      try {
        const result = await callHost({
          action: 'moveWorkspace',
          workspaceId: dialog.workspaceId,
          targetPath: dialog.targetPath.trim(),
        })
        store.set({
          dialog: null,
          completion: {
            title: dialog.title,
            path: result.path,
            sessions: Number.isInteger(result.repointed) ? result.repointed : Array.isArray(result.sessions) ? result.sessions.length : 0,
          },
        })
        refreshSessionList()
      } catch (error) {
        store.set({ dialog: { ...store.state.dialog, busy: false, error: t('dialog.failed', { message: error?.message ?? String(error) }) } })
      }
    }

    async function submitWorkspaceDelete() {
      const dialog = store.state.deleteDialog
      if (dialog === null || dialog.busy) return
      store.set({ deleteDialog: { ...dialog, busy: true, error: null } })
      try {
        const result = await callHost({
          action: 'deleteWorkspace',
          workspaceId: dialog.workspaceId,
        })
        store.set({ deleteDialog: null })
        refreshSessionList()
        const count = Number.isInteger(result?.deletedSessions)
          ? result.deletedSessions
          : Array.isArray(result?.sessions) ? result.sessions.length : dialog.sessions
        showToast(count > 0
          ? t('toast.workspaceDeleted', { title: dialog.title, n: count })
          : t('toast.workspaceDeletedZero', { title: dialog.title }))
      } catch (error) {
        store.set({
          deleteDialog: {
            ...store.state.deleteDialog,
            busy: false,
            error: t('delete.failed', { message: error?.message ?? String(error) }),
          },
        })
      }
    }

    function WorkspaceDialog() {
      const state = useStore()
      const dialog = state.dialog
      React.useEffect(() => {
        if (dialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !dialog.busy) store.set({ dialog: null })
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [dialog === null, dialog?.busy])
      if (dialog === null) return null
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 2147483000,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.35)', padding: 16, pointerEvents: 'auto',
        },
        onClick: (event) => {
          if (event.target === event.currentTarget && !dialog.busy) store.set({ dialog: null })
        },
      }, h('div', {
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'workspace-migration-title',
        style: {
          width: 'min(520px, calc(100vw - 32px))',
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          color: 'var(--dsw-alias-label-primary, #111111)',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))',
          borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,.28)',
          padding: 20, display: 'flex', flexDirection: 'column', gap: 12,
          fontFamily: 'inherit', fontSize: 13, lineHeight: '20px',
        },
      },
        h('div', { id: 'workspace-migration-title', style: { fontWeight: 600, fontSize: 15 } }, t('dialog.title')),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)' } }, t('dialog.desc', { title: dialog.title })),
        h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #777777)', fontSize: 12 } },
          `${t('dialog.currentPath')}: ${dialog.path}`),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontWeight: 500 } }, t('dialog.pathLabel')),
          h('div', { style: { display: 'flex', gap: 8 } },
            h('input', {
              type: 'text',
              value: dialog.targetPath,
              placeholder: t('dialog.pathPlaceholder'),
              disabled: dialog.busy,
              autoFocus: true,
              onChange: (event) => store.set({ dialog: { ...store.state.dialog, targetPath: event.target.value, error: null } }),
              onKeyDown: (event) => {
                if (event.key === 'Enter') void submitWorkspaceMove()
                if (event.key === 'Escape' && !dialog.busy) store.set({ dialog: null })
              },
              style: {
                flex: 1, minWidth: 0, padding: '7px 10px', borderRadius: 8, fontFamily: 'inherit', fontSize: 13,
                border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.2))',
                background: 'var(--dsw-alias-bg-layer-2, #f7f7f8)',
                color: 'var(--dsw-alias-label-primary, #111111)',
              },
            }),
            h('button', {
              type: 'button',
              disabled: dialog.busy,
              onClick: () => { void pickDirectory() },
              style: {
                flex: 'none', border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.2))',
                borderRadius: 8, padding: '7px 12px', cursor: dialog.busy ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 13,
                background: 'transparent', color: 'var(--dsw-alias-label-primary, #111111)',
                opacity: dialog.busy ? 0.5 : 1,
              },
            }, t('dialog.pick')),
          ),
        ),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)', fontSize: 12 } }, t('dialog.note')),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)', fontSize: 12 } }, t('dialog.hint')),
        dialog.error !== null && h('div', {
          role: 'alert',
          style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)', fontSize: 12 },
        }, dialog.error),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
          h('button', {
            type: 'button',
            disabled: dialog.busy,
            onClick: () => store.set({ dialog: null }),
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.2))',
              borderRadius: 8, padding: '7px 14px', cursor: dialog.busy ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 13,
              background: 'transparent', color: 'var(--dsw-alias-label-primary, #111111)',
              opacity: dialog.busy ? 0.5 : 1,
            },
          }, t('dialog.cancel')),
          h('button', {
            type: 'button',
            disabled: dialog.busy,
            onClick: () => { void submitWorkspaceMove() },
            style: {
              border: 'none', borderRadius: 8, padding: '7px 14px', cursor: dialog.busy ? 'default' : 'pointer',
              background: 'var(--dsw-alias-button-primary-fill, #2563eb)',
              color: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
              fontFamily: 'inherit', fontSize: 13, opacity: dialog.busy ? 0.7 : 1,
            },
          }, dialog.busy ? t('dialog.working') : t('dialog.confirm')),
        ),
      ))
    }

    /**
     * Destructive confirmation for deleting a workspace's DSH-side data. The
     * wording mirrors what the Host actually removes and, just as importantly,
     * what it leaves alone: the project directory and its files.
     */
    function DeleteWorkspaceDialog() {
      const state = useStore()
      const dialog = state.deleteDialog
      React.useEffect(() => {
        if (dialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !dialog.busy) store.set({ deleteDialog: null })
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [dialog === null, dialog?.busy])
      if (dialog === null) return null
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 2147483000,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.35)', padding: 16, pointerEvents: 'auto',
        },
        onClick: (event) => {
          if (event.target === event.currentTarget && !dialog.busy) store.set({ deleteDialog: null })
        },
      }, h('div', {
        role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'workspace-migration-delete-title',
        style: {
          width: 'min(520px, calc(100vw - 32px))',
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          color: 'var(--dsw-alias-label-primary, #111111)',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))',
          borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,.28)',
          padding: 20, display: 'flex', flexDirection: 'column', gap: 12,
          fontFamily: 'inherit', fontSize: 13, lineHeight: '20px',
        },
      },
        h('div', { id: 'workspace-migration-delete-title', style: { fontWeight: 600, fontSize: 15 } }, t('delete.title')),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)' } },
          t('delete.desc', { title: dialog.title, n: dialog.sessions })),
        h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #777777)', fontSize: 12 } },
          `${t('dialog.currentPath')}: ${dialog.path}`),
        h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)' } }, t('delete.warning')),
        h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #777777)', fontSize: 12 } }, t('delete.hint')),
        dialog.error !== null && h('div', {
          role: 'alert',
          style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)', fontSize: 12 },
        }, dialog.error),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
          h('button', {
            type: 'button',
            disabled: dialog.busy,
            onClick: () => store.set({ deleteDialog: null }),
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.2))',
              borderRadius: 8, padding: '7px 14px', cursor: dialog.busy ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 13,
              background: 'transparent', color: 'var(--dsw-alias-label-primary, #111111)',
              opacity: dialog.busy ? 0.5 : 1,
            },
          }, t('dialog.cancel')),
          h('button', {
            type: 'button',
            disabled: dialog.busy,
            onClick: () => { void submitWorkspaceDelete() },
            style: {
              border: 'none', borderRadius: 8, padding: '7px 14px', cursor: dialog.busy ? 'default' : 'pointer',
              background: 'var(--dsw-alias-state-error-primary, #dc2626)',
              color: '#ffffff', fontFamily: 'inherit', fontSize: 13, opacity: dialog.busy ? 0.7 : 1,
            },
          }, dialog.busy ? t('delete.working') : t('delete.confirm')),
        ),
      ))
    }

    /**
     * Post-migration confirmation. DSH exposes no plugin-triggered restart, so
     * this window reports what moved, states that titles and the registration
     * are already live, and offers the one action that can still help with a
     * stale client view: reload the page.
     */
    function CompletionDialog() {
      const state = useStore()
      const completion = state.completion
      React.useEffect(() => {
        if (completion === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') store.set({ completion: null })
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [completion === null])
      if (completion === null) return null
      const close = () => store.set({ completion: null })
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 2147483000,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.35)', padding: 16, pointerEvents: 'auto',
        },
        onClick: (event) => {
          if (event.target === event.currentTarget) close()
        },
      }, h('div', {
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'workspace-migration-done-title',
        style: {
          width: 'min(460px, calc(100vw - 32px))',
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          color: 'var(--dsw-alias-label-primary, #111111)',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))',
          borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,.28)',
          padding: 20, display: 'flex', flexDirection: 'column', gap: 12,
          fontFamily: 'inherit', fontSize: 13, lineHeight: '20px',
        },
      },
        h('div', { id: 'workspace-migration-done-title', style: { fontWeight: 600, fontSize: 15 } }, t('done.title')),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)' } },
          t('done.workspace', { title: completion.title, path: completion.path })),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)' } },
          completion.sessions > 0 ? t('done.sessions', { n: completion.sessions }) : t('done.sessionsZero')),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #555555)', fontSize: 12 } }, t('done.noRestart')),
        h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #777777)', fontSize: 12 } }, t('done.reloadHint')),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
          h('button', {
            type: 'button',
            onClick: close,
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.2))',
              borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
              background: 'transparent', color: 'var(--dsw-alias-label-primary, #111111)',
            },
          }, t('done.later')),
          h('button', {
            type: 'button',
            onClick: () => {
              close()
              window.location.reload()
            },
            style: {
              border: 'none', borderRadius: 8, padding: '7px 14px', cursor: 'pointer',
              background: 'var(--dsw-alias-button-primary-fill, #2563eb)',
              color: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
              fontFamily: 'inherit', fontSize: 13,
            },
          }, t('done.reload')),
        ),
      ))
    }

    function Toast() {
      const state = useStore()
      const toast = state.toast
      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => {
          if (store.state.toast?.id === toast.id) store.set({ toast: null })
        }, 8000)
        return () => clearTimeout(timer)
      }, [toast?.id])
      if (toast === null) return null
      return h('div', {
        role: 'status',
        style: {
          position: 'fixed', left: '50%', bottom: 24, transform: 'translateX(-50%)',
          zIndex: 2147483000, pointerEvents: 'auto', maxWidth: 'min(560px, calc(100vw - 32px))',
          display: 'flex', alignItems: 'center', gap: 12,
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          color: 'var(--dsw-alias-label-primary, #111111)',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))',
          borderRadius: 10, boxShadow: '0 8px 28px rgba(0,0,0,.22)',
          padding: '10px 14px', fontFamily: 'inherit', fontSize: 13,
        },
      },
        h('span', { style: { minWidth: 0 } }, toast.text),
        toast.action !== undefined && h('button', {
          type: 'button',
          onClick: () => {
            const action = toast.action
            store.set({ toast: null })
            void action.run()
          },
          style: {
            flex: 'none', border: 'none', borderRadius: 6, padding: '3px 8px', cursor: 'pointer',
            background: 'var(--dsw-alias-bg-layer-2, #f1f1f3)',
            color: 'var(--dsw-alias-link, #2563eb)',
            fontFamily: 'inherit', fontSize: 13, fontWeight: 500,
          },
        }, toast.action.label),
      )
    }

    let draggingSessionId = null
    let highlighted = null

    function clearHighlight() {
      if (highlighted !== null) {
        highlighted.style.outline = ''
        highlighted.style.outlineOffset = ''
        highlighted = null
      }
    }

    function rowOf(element, prefix) {
      const row = element?.closest?.(`[data-row-key^="${prefix}"]`)
      return row
    }

    function installDragAndDrop(ctx) {
      const sessionOf = (event) => {
        const row = rowOf(event.target, 'session:')
        return row?.getAttribute('data-row-key')?.slice('session:'.length)
      }
      const onDragStart = (event) => {
        draggingSessionId = sessionOf(event) ?? null
      }
      const onDragEnd = () => {
        draggingSessionId = null
        clearHighlight()
      }
      const onDragOver = (event) => {
        if (draggingSessionId === null) {
          clearHighlight()
          return
        }
        const row = rowOf(event.target, 'workspace:')
        if (row === undefined) {
          clearHighlight()
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
        if (highlighted !== row) {
          clearHighlight()
          highlighted = row
          row.style.outline = '2px solid var(--dsw-alias-brand-primary, #2563eb)'
          row.style.outlineOffset = '-2px'
        }
      }
      const onDrop = (event) => {
        if (draggingSessionId === null) return
        const row = rowOf(event.target, 'workspace:')
        if (row === undefined) return
        event.preventDefault()
        event.stopPropagation()
        const workspaceId = row.getAttribute('data-row-key')?.slice('workspace:'.length)
        const sessionId = draggingSessionId
        draggingSessionId = null
        clearHighlight()
        if (workspaceId === undefined || workspaceId === '' || sessionId === undefined) return
        const target = workspaceItems().find((workspace) => workspace.workspaceId === workspaceId)
        if (target === undefined) return
        const info = findSessionInfo(sessionId)
        void moveSession(sessionId, info?.displayTitle ?? sessionId, target)
      }
      document.addEventListener('dragstart', onDragStart, true)
      document.addEventListener('dragend', onDragEnd, true)
      document.addEventListener('dragover', onDragOver, true)
      document.addEventListener('drop', onDrop, true)
      ctx.effect(() => () => {
        document.removeEventListener('dragstart', onDragStart, true)
        document.removeEventListener('dragend', onDragEnd, true)
        document.removeEventListener('dragover', onDragOver, true)
        document.removeEventListener('drop', onDrop, true)
        clearHighlight()
      }, 'workspace-migration: drag and drop')
    }

    function findSessionInfo(sessionId) {
      try {
        const snapshot = services?.sessions?.list?.getSnapshot?.()
        return snapshot?.byId?.[sessionId]
      } catch {
        return undefined
      }
    }

    /**
     * The built-in workspace menu registers its own "Delete workspace" and
     * "Archive all sessions" items. The context-menu API has no withdraw-by-id
     * operation, so hide those items at their own predicates: their resolve()
     * is gated by the `workspace/delete` and `workspace/archiveAllSessions`
     * access sources. Only those two sources become stable false observables;
     * every other access lookup passes through unchanged and Host access
     * enforcement is untouched. Our "彻底删除工作区" item replaces delete.
     */
    function hideBuiltinWorkspaceMenuItems(ctx) {
      const access = safeGet(ctx, 'remoteAccess')
      if (access === undefined || access === null || typeof access.source !== 'function') return
      const hiddenActions = new Set(['workspace/delete', 'workspace/archiveAllSessions'])
      const ownDescriptor = Object.getOwnPropertyDescriptor(access, 'source')
      const original = access.source
      const hidden = { getSnapshot: () => false, subscribe: () => () => {} }
      const source = function (kind, id, action) {
        if (kind === 'workspace' && hiddenActions.has(action)) return hidden
        return original.apply(this, arguments)
      }
      try {
        Object.defineProperty(access, 'source', { configurable: true, writable: true, value: source })
      } catch {
        return
      }
      ctx.effect(() => () => {
        try {
          if (ownDescriptor !== undefined) Object.defineProperty(access, 'source', ownDescriptor)
          else Reflect.deleteProperty(access, 'source')
        } catch {
          /* The plugin is unloading; the access service may already be gone. */
        }
      }, 'workspace-migration: hide builtin workspace menu items')
    }

    function applyClient(ctx) {
      services = {
        workspaces: safeGet(ctx, 'workspaces'),
        sessions: safeGet(ctx, 'sessions'),
        uiWorkspace: safeGet(ctx, 'uiWorkspace'),
      }
      hideBuiltinWorkspaceMenuItems(ctx)
      translateFn = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-migration: dictionaries')
      token = meta('dsh-workspace-migration-token')
      route = meta('dsh-workspace-migration-route') ?? route
      defaultTarget = typeof globalThis.__DSH_WORKSPACE_MIGRATION_DEFAULT_TARGET__ === 'string'
        ? globalThis.__DSH_WORKSPACE_MIGRATION_DEFAULT_TARGET__
        : ''

      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
        name: 'contextMenu.icon', key: 'workspace-migration.move',
      }, IconRightUpOutlineRegular))
      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
        name: 'contextMenu.icon', key: 'workspace-migration.delete',
      }, IconTrashOutlineRegular))

      ctx.effect(() => ctx.contextMenus.register({
        id: 'workspace-migration.session',
        target: 'session',
        order: 420,
        resolve(target) {
          const current = workspaceOfSession(target.sessionId)
          const candidates = workspaceItems().filter((workspace) =>
            workspace.workspaceId !== current?.workspaceId)
          if (candidates.length === 0) return []
          return [{
            id: 'move-session',
            label: t('menu.moveSession'),
            icon: { key: 'workspace-migration.move' },
            children: candidates.map((workspace) => ({
              id: `to-${workspace.workspaceId}`,
              label: `${workspaceLabel(workspace)}  ·  ${shortPath(workspace.path)}`,
              run: () => moveSession(target.sessionId, target.displayTitle, workspace),
            })),
          }]
        },
      }), 'workspace-migration: session menu')

      ctx.effect(() => ctx.contextMenus.register({
        id: 'workspace-migration.workspace',
        target: 'workspace',
        order: 250,
        resolve(target) {
          const busy = workspaceInUse(target.workspaceId)
          return [
            {
              id: 'move-workspace',
              label: busy ? t('menu.moveWorkspaceBusy') : t('menu.moveWorkspace'),
              icon: { key: 'workspace-migration.move' },
              disabled: busy,
              run: () => {
                if (workspaceInUse(target.workspaceId)) {
                  showToast(t('toast.workspaceBusy'))
                  return
                }
                openWorkspaceDialog(target)
              },
            },
            {
              id: 'delete-workspace',
              label: busy ? t('menu.deleteWorkspaceBusy') : t('menu.deleteWorkspace'),
              icon: { key: 'workspace-migration.delete' },
              disabled: busy,
              danger: true,
              separatorBefore: true,
              run: () => {
                if (workspaceInUse(target.workspaceId)) {
                  showToast(t('toast.deleteBusy'))
                  return
                }
                openDeleteDialog(target)
              },
            },
          ]
        },
      }), 'workspace-migration: workspace menu')

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'workspace-migration-dialog', order: 100,
      }, WorkspaceDialog))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'workspace-migration-done', order: 110,
      }, CompletionDialog))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'workspace-migration-delete-dialog', order: 105,
      }, DeleteWorkspaceDialog))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'workspace-migration-toast', order: 120,
      }, Toast))

      installDragAndDrop(ctx)
    }

    function safeGet(ctx, name) {
      try {
        return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
      } catch {
        return undefined
      }
    }

    return {
      inject: ['slots', 'locale', 'contextMenus', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        applyClient(ctx)
      },
    }
  },
})
