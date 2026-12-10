/**
 * Session manager — Client half.
 *
 * Two surfaces over one Host routine:
 * 1. a legacy Session row-menu entry that deletes one archived Session, and
 * 2. a "Session manager" Settings section that filters every Session by title
 *    and Workspace, archives or restores one or many, and permanently deletes
 *    the archived ones it is told to.
 *
 * @module @local/dsh-session-manager/client
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /**
     * The design-system icon set, when this Host exposes it. The Settings panel
     * falls back to a gear for any section that registers no icon, so the
     * fallback drawing below keeps the navigation honest either way.
     */
    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    } catch {
      primitives = null
    }

    /**
     * The Settings panel is portalled straight onto `document.body`, so a
     * dialog rendered inside the app's own overlay layer can still land
     * underneath it, and one rendered inside the section is clipped by the
     * panel's scroll column. Portalling to the same place as the panel puts the
     * two in one stacking context, where our z-index wins.
     *
     * The module registry may expose the namespace either directly or under
     * `default`, so both are probed.
     */
    let createPortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom !== null && typeof reactDom.createPortal === 'function') createPortal = reactDom.createPortal
      else if (reactDom?.default !== undefined && typeof reactDom.default.createPortal === 'function') {
        createPortal = reactDom.default.createPortal
      }
    } catch {
      createPortal = null
    }

    /** Host routes shared with the Host half. */
    const ROUTE_DELETE_ONE = '/api/session-manager/delete'
    const ROUTE_DELETE_MANY = '/api/session-manager/delete-many'

    /**
     * Runtime UI copy for both surfaces. The Client locale service owns these
     * dictionaries; this bundle's locale/*.json files only carry the Host-side
     * plugin display metadata (meta.title, meta.description, meta.detail).
     */
    const DICTIONARY = {
      zh: {
        menu: '永久删除',
        sectionNav: '会话管理',
        title: '会话管理',
        subtitle: '按名称和工作空间筛选全部会话，批量归档、取消归档或永久删除已归档会话。',
        filterName: '会话名称',
        filterNamePlaceholder: '输入名称筛选…',
        filterWorkspace: '工作空间',
        allWorkspaces: '全部工作空间',
        ungrouped: '未分组',
        filterState: '状态',
        allStates: '全部会话',
        onlyArchived: '仅已归档',
        onlyActive: '仅未归档',
        colSession: '会话',
        colActions: '操作',
        statusArchived: '已归档',
        statusActive: '未归档',
        archive: '归档',
        unarchive: '取消归档',
        deleteOne: '永久删除',
        selectedCount: '已选 {n} 项',
        totalCount: '共 {n} 个会话',
        selectAll: '全选当前列表',
        batchArchive: '归档',
        batchUnarchive: '取消归档',
        batchDelete: '永久删除',
        empty: '没有符合条件的会话。',
        loading: '正在载入会话…',
        noticeArchived: '已归档 {n} 个会话。',
        noticeUnarchived: '已取消归档 {n} 个会话。',
        noticeDeleted: '已永久删除 {n} 个会话。',
        noticePruned: '已清理 {n} 个失效归档标记，未删除对应会话文件。',
        deleting: '该会话正在删除，请完成后再取消归档。',
        failedItem: '{id}：{message}',
        invalidResponse: '服务返回了无效或不完整的删除结果。',
        notFinished: '删除已中止，该会话未被删除。',
        retirementFailed: '驻留会话未能安全退役，相关删除树已保持保护。请重启 DSH 后重试。',
        detachUnavailable: '当前 DSH 缺少驻留会话退役接口，未删除文件。',
        noticePartial: '完成，但 {n} 项被跳过或失败。',
        skipInUse: '有 {n} 个会话正在执行中，未能删除。',
        skipNotArchived: '有 {n} 个会话已不是归档状态，已跳过。',
        skipFailed: '有 {n} 个会话删除失败。',
        busy: '正在处理…',
        progress: '正在处理 {done} / {total}…',
        progressBar: '删除进度',
        confirmTitle: '永久删除会话？',
        confirmBody: '这会从磁盘移除会话日志，无法恢复。',
        confirmChildren: '已选会话派生出的子会话会一并删除。',
        confirmSkipActive: '另有 {n} 个未归档会话不会被删除。',
        confirmOne: '删除这个已归档会话？',
        confirm: '永久删除',
        cancel: '取消',
        notArchived: '只有已归档的会话才能删除。',
        inUse: '该会话正在执行中，请先停止或等它结束后再删除。',
        failed: '删除失败。',
        renderFailed: '会话管理加载失败：{message}',
        unnamed: '未命名',
      },
      en: {
        menu: 'Delete permanently',
        sectionNav: 'Session manager',
        title: 'Session manager',
        subtitle: 'Filter every Session by name and Workspace, then archive, restore, or permanently delete archived ones.',
        filterName: 'Session name',
        filterNamePlaceholder: 'Filter by name…',
        filterWorkspace: 'Workspace',
        allWorkspaces: 'All workspaces',
        ungrouped: 'Ungrouped',
        filterState: 'State',
        allStates: 'All sessions',
        onlyArchived: 'Archived only',
        onlyActive: 'Active only',
        colSession: 'Session',
        colActions: 'Actions',
        statusArchived: 'Archived',
        statusActive: 'Active',
        archive: 'Archive',
        unarchive: 'Restore',
        deleteOne: 'Delete permanently',
        selectedCount: '{n} selected',
        totalCount: '{n} sessions',
        selectAll: 'Select all shown',
        batchArchive: 'Archive',
        batchUnarchive: 'Restore',
        batchDelete: 'Delete',
        empty: 'No Session matches these filters.',
        loading: 'Loading sessions…',
        noticeArchived: 'Archived {n} session(s).',
        noticeUnarchived: 'Restored {n} session(s).',
        noticeDeleted: 'Permanently deleted {n} session(s).',
        noticePruned: 'Cleared {n} stale archive mark(s); no corresponding Session files were deleted.',
        deleting: 'This Session is being deleted. Wait for deletion to finish before restoring it.',
        failedItem: '{id}: {message}',
        invalidResponse: 'The server returned an invalid or incomplete deletion result.',
        notFinished: 'Deletion stopped; this Session was not deleted.',
        retirementFailed: 'A resident Session could not be retired safely; the affected deletion tree remains protected. Restart DSH before retrying.',
        detachUnavailable: 'This DSH build lacks the resident Session retirement APIs; no files were deleted.',
        noticePartial: 'Finished, but {n} item(s) were skipped or failed.',
        skipInUse: '{n} Session(s) are still running and could not be deleted.',
        skipNotArchived: '{n} Session(s) are no longer archived and were skipped.',
        skipFailed: '{n} Session(s) could not be deleted.',
        busy: 'Working…',
        progress: 'Working {done} / {total}…',
        progressBar: 'Deletion progress',
        confirmTitle: 'Delete Sessions permanently?',
        confirmBody: 'This removes the Session logs from disk and cannot be undone.',
        confirmChildren: 'Child Sessions delegated from the selection are deleted too.',
        confirmSkipActive: '{n} active session(s) in this selection are left alone.',
        confirmOne: 'Delete this archived Session?',
        confirm: 'Delete permanently',
        cancel: 'Cancel',
        notArchived: 'Only archived Sessions can be deleted.',
        inUse: 'This Session is still running. Stop it or wait for it to finish, then delete.',
        failed: 'The Session could not be deleted.',
        renderFailed: 'Session manager failed: {message}',
        unnamed: 'Untitled',
      },
    }

    /** Every key, taken from the English baseline dictionary. */
    const COPY_KEYS = Object.keys(DICTIONARY.en)

    /**
     * Resolve the whole dictionary for the active locale. The slot renderer
     * hands each entry a `t` seat whose identity changes with the locale
     * revision, so memoizing on `t` refreshes the copy when the language
     * changes.
     * @param t - bound translate function for this plugin's namespace.
     * @returns one string per dictionary key.
     */
    function copyOf(t) {
      const copy = {}
      for (const key of COPY_KEYS) copy[key] = t(key)
      return copy
    }

    /**
     * Fill `{name}` placeholders in one message.
     * @param template - message with placeholders.
     * @param values - replacement values.
     * @returns the interpolated message.
     */
    function fill(template, values) {
      return template.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole))
    }

    /**
     * Post one JSON body to a Host route.
     * @param route - absolute route path.
     * @param body - JSON-serializable payload.
     * @returns the HTTP status and decoded body.
     */
    async function postJson(route, body) {
      const response = await fetch(route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let decoded
      try {
        decoded = await response.json()
      } catch {
        decoded = undefined
      }
      return { status: response.status, body: decoded }
    }

    /** Decode both routes without treating HTTP 200 alone as proof of success. */
    function decodeDeletion(outcome, requested) {
      const body = outcome?.body
      let invalid = body === null || typeof body !== 'object' || Array.isArray(body)
      const ids = (value, required = false) => {
        if (value === undefined && !required) return []
        if (!Array.isArray(value)) { invalid = true; return [] }
        if (value.some(id => typeof id !== 'string' || id === '')) invalid = true
        return [...new Set(value.filter(id => typeof id === 'string' && id !== ''))]
      }
      const records = value => {
        if (value === undefined) return []
        if (!Array.isArray(value)) { invalid = true; return [] }
        return value.flatMap(entry => {
          if (entry === null || typeof entry !== 'object' || typeof entry.sessionId !== 'string' || entry.sessionId === '') {
            invalid = true
            return []
          }
          return [{ sessionId: entry.sessionId, code: entry.code, message: entry.message }]
        })
      }
      const deleted = ids(body?.deleted, true)
      const pruned = body?.staleMarkPruned === true ? [...requested] : ids(body?.staleMarksPruned)
      const refused = records(body?.refused)
      const failed = []
      for (const entry of records(body?.failed)) {
        if (entry.code === 'in-use' || entry.code === 'not-archived') refused.push(entry)
        else failed.push(entry)
      }
      const covered = new Set([...deleted, ...pruned, ...failed.map(entry => entry.sessionId), ...refused.map(entry => entry.sessionId)])
      const fallback = sessionId => ({ sessionId, code: body?.code ?? 'invalid-response', message: typeof body?.message === 'string' ? body.message : undefined })
      for (const id of requested) {
        if (covered.has(id)) continue
        const entry = fallback(id)
        if (entry.code === 'in-use' || entry.code === 'not-archived') refused.push(entry)
        else failed.push(entry)
      }
      if ((invalid || outcome?.status !== 200 || body?.ok !== true) && failed.length === 0 && refused.length === 0) {
        failed.push({ ...fallback(requested[0]), ...(invalid ? { code: 'invalid-response', message: undefined } : {}) })
      }
      return { deleted, pruned, failed, refused }
    }

    function deletionNotice(result, copy) {
      if (result.deleted.length > 0) return fill(copy.noticeDeleted, { n: result.deleted.length })
      if (result.pruned.length > 0) return fill(copy.noticePruned, { n: result.pruned.length })
      return null
    }

    /** Include actual progress and the id/reason of every unsuccessful Session. */
    function deletionFailure(result, copy) {
      const details = [...result.refused, ...result.failed].map(entry => {
        const message = entry.code === 'in-use' ? copy.inUse
          : entry.code === 'not-archived' ? copy.notArchived
            : entry.code === 'detach-failed' || entry.code === 'retirement-failed' ? copy.retirementFailed
              : entry.code === 'detach-unavailable' ? copy.detachUnavailable
                : entry.code === 'invalid-response' ? copy.invalidResponse
                  : entry.code === 'interrupted' ? copy.notFinished
                    : typeof entry.message === 'string' && entry.message !== '' ? entry.message : copy.failed
        return fill(copy.failedItem, { id: entry.sessionId, message })
      })
      if (details.length === 0) return null
      return [deletionNotice(result, copy), ...details].filter(Boolean).join(' ')
    }

    /**
     * Upper bound on how long one frame yield may take. A hidden window never
     * calls `requestAnimationFrame`, and the work must not stall behind it.
     */
    const PAINT_TIMEOUT_MS = 32

    /**
     * Resolve once the browser has had a chance to paint.
     *
     * React batches every update made in one synchronous run, and a progress
     * reading is always followed by more work in the same task. Without a frame
     * between readings they collapse into the last one — which for a finished
     * delete was the clear itself, so the bar went from `0 / n` straight to
     * removed and never showed a single step.
     *
     * `setTimeout` after the frame callback runs past the paint itself; the
     * timeout fallback covers windows that never fire the callback at all.
     * @returns a promise that settles after the next frame.
     */
    function nextPaint() {
      if (typeof requestAnimationFrame !== 'function') {
        return new Promise(resolve => { setTimeout(resolve, 0) })
      }
      return new Promise(resolve => {
        let settled = false
        let fallback
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(fallback)
          resolve()
        }
        requestAnimationFrame(() => { setTimeout(finish, 0) })
        fallback = setTimeout(finish, PAINT_TIMEOUT_MS)
      })
    }

    /**
     * @param danger - whether this is the destructive primary action.
     * @param quiet - whether this is a low-emphasis inline control.
     * @returns inline styling that follows the host theme tokens.
     */
    function buttonStyle(danger, quiet) {
      if (quiet) {
        return {
          padding: '4px 8px',
          borderRadius: '6px',
          border: '1px solid var(--dsw-alias-border-l1)',
          background: 'transparent',
          color: 'var(--dsw-alias-label-primary)',
          font: 'inherit',
          fontSize: '12px',
          cursor: 'pointer',
        }
      }
      return {
        padding: '6px 14px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: danger ? 'var(--dsw-alias-state-error-primary)' : 'transparent',
        color: danger ? '#ffffff' : 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        cursor: 'pointer',
      }
    }

    /**
     * The one column template shared by the header row and every body row, so
     * the two can never drift apart: checkbox, identity, actions.
     */
    const COLUMNS = '18px minmax(0, 1fr) auto'

    // ---------------------------------------------------------------------
    // Row glyphs and the manager stylesheet.
    // ---------------------------------------------------------------------

    /** One stylesheet for the manager page, injected once. */
    const STYLE_KEY = '@local/dsh-session-manager/manager.css'
    const STYLE_TEXT = `
.asp-tag{flex:none;font-size:11px;line-height:16px;padding:0 7px;border-radius:999px;border:1px solid;font-weight:500;letter-spacing:.01em}
.asp-tag[data-on="1"]{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 42%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 13%,transparent)}
.asp-tag[data-on="0"]{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 7%,transparent)}
.asp-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));opacity:.62}
.asp-check{cursor:pointer;margin:0;flex:none}
.asp-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;flex:none}
@media (hover:hover){.asp-iconbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.asp-iconbtn:disabled{opacity:.45;cursor:default}
.asp-iconbtn[data-tone="danger"]{color:var(--dsw-alias-state-error-primary)}
@media (hover:hover){.asp-iconbtn[data-tone="danger"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}}
.asp-tip{position:fixed;z-index:2147483001;pointer-events:none;transform:translate(-50%,-100%);margin-top:-7px;padding:4px 8px;border-radius:6px;font-size:12px;line-height:16px;white-space:nowrap;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 6px 18px rgba(0,0,0,.3)}
.asp-tip[data-below="1"]{transform:translate(-50%,0);margin-top:7px}
.asp-field{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;appearance:none;-webkit-appearance:none;outline:none;transition:border-color .15s}
.asp-field::placeholder{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));opacity:.8}
.asp-field:focus{border-color:var(--dsw-alias-brand-primary)}
.asp-field::-webkit-search-cancel-button,.asp-field::-webkit-search-decoration,.asp-field::-webkit-search-results-button{-webkit-appearance:none;display:none}
.asp-select{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;height:32px;padding:0 8px 0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;text-align:left}
@media (hover:hover){.asp-select:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.asp-select[aria-expanded="true"]{border-color:var(--dsw-alias-brand-primary)}
.asp-select-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.asp-select-chevron{flex:none;display:flex;opacity:.6}
.asp-menu{position:fixed;z-index:2147483002;margin:0;padding:4px;list-style:none;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 10px 28px rgba(0,0,0,.35);max-height:280px;overflow-y:auto;overscroll-behavior:contain}
.asp-option{padding:6px 10px;border-radius:6px;font-size:13px;line-height:18px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary)}
@media (hover:hover){.asp-option:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.asp-option[aria-selected="true"]{color:var(--dsw-alias-brand-primary);font-weight:500}
.asp-option[data-active="1"]{background:var(--dsw-alias-interactive-bg-hover)}
`
    // The page stylesheet is rewritten on every load so a hot-reloaded module
    // never keeps serving the previous version's rules.
    if (typeof document !== 'undefined') {
      const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_KEY)}]`)
      const tag = existing ?? document.createElement('style')
      if (existing === null) {
        tag.dataset.plugin = '@local/dsh-session-manager'
        tag.dataset.pluginCss = STYLE_KEY
        document.head.appendChild(tag)
      }
      tag.textContent = STYLE_TEXT
    }

    /** Shipped icon names, so a row action and its fallback agree. */
    const ACTION_ICONS = {
      archive: { shipped: 'IconArchiveOutlineRegular', path: 'M1.6 5.4h12.8M2.9 5.4v7.4a1.2 1.2 0 0 0 1.2 1.2h7.8a1.2 1.2 0 0 0 1.2-1.2V5.4M6.2 8.4h3.6' },
      unarchive: { shipped: 'IconUnarchiveOutlineRegular', path: 'M1.6 5.4h12.8M2.9 5.4v7.4a1.2 1.2 0 0 0 1.2 1.2h7.8a1.2 1.2 0 0 0 1.2-1.2V5.4M8 12.6V7.6M5.9 9.6 8 7.5l2.1 2.1' },
      delete: { shipped: 'IconTrashOutlineRegular', path: 'M2.6 4.5h10.8M6.2 4.5V3.2a.7.7 0 0 1 .7-.7h2.2a.7.7 0 0 1 .7.7v1.3M3.9 4.5l.5 8.2a1 1 0 0 0 1 .9h5.2a1 1 0 0 0 1-.9l.5-8.2M6.6 7.3v3.6M9.4 7.3v3.6' },
    }

    /**
     * @param props - which action glyph to draw and its edge length.
     */
    function ActionIcon(props) {
      const entry = ACTION_ICONS[props.name]
      const size = typeof props.size === 'number' ? props.size : 15
      const Shipped = primitives === null ? undefined : primitives[entry.shipped]
      if (typeof Shipped === 'function') return h(Shipped, { size })
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.35,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      }, h('path', { d: entry.path }))
    }

    // ---------------------------------------------------------------------
    // Hover tooltip store.
    //
    // Kept outside React state on purpose: the row list can hold hundreds of
    // rows, and moving the pointer from icon to icon must repaint the tooltip
    // alone, not the whole table.
    // ---------------------------------------------------------------------

    const tip = {
      state: { text: null, x: 0, y: 0, below: false },
      listeners: new Set(),
      subscribe(listener) {
        tip.listeners.add(listener)
        return () => { tip.listeners.delete(listener) }
      },
      getSnapshot() {
        return tip.state
      },
      set(next) {
        tip.state = next
        for (const listener of [...tip.listeners]) listener()
      },
    }

    /**
     * Anchor the tooltip to a control, flipping below it when there is no room
     * above.
     *
     * @param text - what the control does.
     * @param element - the hovered button.
     */
    function showTip(text, element) {
      const rect = element.getBoundingClientRect()
      const below = rect.top < 48
      tip.set({
        text,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(below ? rect.bottom : rect.top),
        below,
      })
    }

    /** Hide the tooltip if one is showing. */
    function hideTip() {
      const current = tip.getSnapshot()
      if (current.text === null) return
      tip.set({ text: null, x: 0, y: 0, below: false })
    }

    /** The single tooltip element, mounted with the shell overlay. */
    function Tooltip() {
      const state = React.useSyncExternalStore(tip.subscribe, tip.getSnapshot, tip.getSnapshot)
      if (state.text === null) return null
      return h('div', {
        className: 'asp-tip',
        role: 'tooltip',
        'data-below': state.below ? '1' : '0',
        style: { left: `${state.x}px`, top: `${state.y}px` },
      }, state.text)
    }

    // ---------------------------------------------------------------------
    // Filter controls.
    // ---------------------------------------------------------------------

    /** A chevron for the select trigger. */
    function ChevronDown() {
      return h('svg', {
        width: 12,
        height: 12,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }, h('path', { d: 'm3.5 6 4.5 4.5L12.5 6' }))
    }

    /**
     * A listbox that opens as a fixed-position popup, so the panel's own
     * scroll container can never clip it. Arrow keys, Home/End, Enter, Escape
     * and Tab all work, and the trigger reports the open state to assistive
     * technology.
     *
     * @param props - current value, options, change handler, and button label.
     */
    function FilterSelect(props) {
      const options = props.options
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [activeIndex, setActiveIndex] = React.useState(0)
      const buttonRef = React.useRef(null)
      const menuRef = React.useRef(null)
      const current = options.find(option => option.value === props.value)
      const listId = React.useId()

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = event => {
          if (menuRef.current !== null && menuRef.current.contains(event.target)) return
          if (buttonRef.current !== null && buttonRef.current.contains(event.target)) return
          setOpen(false)
        }
        window.addEventListener('mousedown', onPointerDown, true)
        return () => { window.removeEventListener('mousedown', onPointerDown, true) }
      }, [open])

      // Focus lands in the popup so the keyboard can drive it immediately.
      React.useEffect(() => {
        if (open && menuRef.current !== null) menuRef.current.focus()
      }, [open])

      const commit = index => {
        const option = options[index]
        if (option !== undefined) props.onChange(option.value)
        setOpen(false)
        if (buttonRef.current !== null) buttonRef.current.focus()
      }

      const toggle = () => {
        if (open) {
          setOpen(false)
          return
        }
        const index = options.findIndex(option => option.value === props.value)
        setActiveIndex(index === -1 ? 0 : index)
        const rect = buttonRef.current === null ? null : buttonRef.current.getBoundingClientRect()
        setAnchor(rect)
        setOpen(true)
      }

      const onMenuKeyDown = event => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex(index => (index + 1) % options.length)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex(index => (index - 1 + options.length) % options.length)
        } else if (event.key === 'Home') {
          event.preventDefault()
          setActiveIndex(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          setActiveIndex(options.length - 1)
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          commit(activeIndex)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
          if (buttonRef.current !== null) buttonRef.current.focus()
        } else if (event.key === 'Tab') {
          setOpen(false)
        }
      }

      return h('div', { style: { minWidth: 0 } },
        h('button', {
          ref: buttonRef,
          type: 'button',
          className: 'asp-select',
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': props.label,
          onClick: toggle,
          onKeyDown: event => {
            if (open) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              toggle()
            }
          },
        },
        h('span', { className: 'asp-select-label' }, current === undefined ? '' : current.label),
        h('span', { className: 'asp-select-chevron' }, h(ChevronDown))),
        open && anchor !== null && h('ul', {
          ref: menuRef,
          id: listId,
          role: 'listbox',
          tabIndex: -1,
          className: 'asp-menu',
          'aria-label': props.label,
          'aria-activedescendant': `${listId}-${activeIndex}`,
          onKeyDown: onMenuKeyDown,
          style: {
            left: `${Math.round(anchor.left)}px`,
            top: `${Math.round(anchor.bottom + 4)}px`,
            minWidth: `${Math.round(anchor.width)}px`,
            outline: 'none',
          },
        }, options.map((option, index) => h('li', {
          key: option.value,
          id: `${listId}-${index}`,
          role: 'option',
          'aria-selected': option.value === props.value ? 'true' : 'false',
          'data-active': index === activeIndex ? '1' : '0',
          className: 'asp-option',
          onMouseEnter: () => { setActiveIndex(index) },
          onClick: () => { commit(index) },
        }, option.label))))
    }

    // ---------------------------------------------------------------------
    // Settings navigation icon.
    // ---------------------------------------------------------------------

    /**
     * A list glyph: three text lines with leading bullets. It reads as "every
     * Session, one list" instead of borrowing the generic gear the panel shows
     * for a section that registers no icon.
     *
     * @param props - the section slot's `size` (and `active`, which only tunes
     *   stroke weight in the shipped icon set and is ignored here).
     */
    function SessionListIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 16
      const Shipped = primitives === null ? undefined : primitives.IconFlatListOutlineRegular
      if (typeof Shipped === 'function') return h(Shipped, { size })
      const dot = { fill: 'currentColor', stroke: 'none' }
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        'aria-hidden': true,
        focusable: false,
      },
      h('circle', { cx: 2.6, cy: 4, r: 0.95, ...dot }),
      h('circle', { cx: 2.6, cy: 8, r: 0.95, ...dot }),
      h('circle', { cx: 2.6, cy: 12, r: 0.95, ...dot }),
      h('path', { d: 'M5.8 4h8.4M5.8 8h8.4M5.8 12h8.4' }))
    }

    // ---------------------------------------------------------------------
    // Shared confirmation store, driven by both surfaces.
    // ---------------------------------------------------------------------

    const confirm = {
      state: { open: false, title: '', lines: [], note: null, pending: false, progress: null, error: null, onConfirm: null },
      listeners: new Set(),
      subscribe(listener) {
        confirm.listeners.add(listener)
        return () => { confirm.listeners.delete(listener) }
      },
      getSnapshot() {
        return confirm.state
      },
      set(next) {
        confirm.state = next
        for (const listener of [...confirm.listeners]) listener()
      },
    }

    /**
     * @param options - title, detail lines, optional note, and confirm callback.
     */
    function openConfirm(options) {
      confirm.set({
        open: true,
        title: options.title,
        lines: options.lines ?? [],
        note: options.note ?? null,
        pending: false,
        progress: null,
        error: null,
        onConfirm: options.onConfirm,
      })
    }

    /**
     * Report progress for the action the dialog is currently running. The
     * dialog covers the page underneath, so this is the readout a user watching
     * a long bulk delete actually sees.
     * @param progress - `{ done, total }`, or null to clear.
     */
    function setConfirmProgress(progress) {
      const current = confirm.getSnapshot()
      if (!current.open) return
      confirm.set({ ...current, progress })
    }

    /** Dismiss the confirmation unless its action is running. */
    function closeConfirm() {
      const current = confirm.getSnapshot()
      if (current.pending || !current.open) return
      confirm.set({ ...current, open: false, error: null, onConfirm: null })
    }

    /** Run the confirmed action. */
    async function runConfirm() {
      const current = confirm.getSnapshot()
      if (!current.open || current.pending || typeof current.onConfirm !== 'function') return
      confirm.set({ ...current, pending: true, progress: null, error: null })
      try {
        await current.onConfirm()
        confirm.set({ ...confirm.getSnapshot(), pending: false, progress: null, open: false, onConfirm: null })
      } catch (error) {
        confirm.set({
          ...confirm.getSnapshot(),
          pending: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    /** The single frame-wide confirmation dialog used by both surfaces. */
    function ConfirmDialog(props) {
      const state = React.useSyncExternalStore(
        listener => confirm.subscribe(listener),
        () => confirm.getSnapshot(),
        () => confirm.getSnapshot(),
      )
      const copy = React.useMemo(() => copyOf(props.t), [props.t])
      const primaryRef = React.useRef(null)

      React.useEffect(() => {
        if (!state.open) return undefined
        const onKey = event => {
          if (event.key === 'Escape') closeConfirm()
        }
        window.addEventListener('keydown', onKey)
        if (primaryRef.current !== null) primaryRef.current.focus()
        return () => { window.removeEventListener('keydown', onKey) }
      }, [state.open])

      if (!state.open) return null
      const overlay = h('div', {
        'data-dsh-asp': 'dialog',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.35)',
        },
        onMouseDown: event => {
          if (event.target === event.currentTarget) closeConfirm()
        },
      }, h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dsh-asp-confirm-title',
        style: {
          width: 'min(460px, calc(100vw - 48px))',
          maxHeight: 'calc(100vh - 96px)',
          overflow: 'auto',
          boxSizing: 'border-box',
          padding: '20px',
          borderRadius: '12px',
          background: 'var(--dsw-alias-bg-overlay)',
          color: 'var(--dsw-alias-label-primary)',
          border: '1px solid var(--dsw-alias-border-l1)',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.28)',
        },
      },
      h('h2', {
        id: 'dsh-asp-confirm-title',
        style: { margin: '0 0 10px', fontSize: '15px', fontWeight: 600 },
      }, state.title),
      h('p', { style: { margin: '0 0 4px', fontSize: '13px' } }, copy.confirmBody),
      h('p', {
        style: { margin: '0 0 12px', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' },
      }, copy.confirmChildren),
      state.lines.length > 0 && h('ul', {
        style: { margin: '0 0 16px', paddingLeft: '18px', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' },
      }, state.lines.map((line, index) => h('li', { key: index, style: { wordBreak: 'break-word' } }, line))),
      state.note !== null && h('p', {
        style: { margin: '0 0 16px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
      }, state.note),
      state.error !== null && h('p', {
        role: 'alert',
        style: { margin: '0 0 12px', fontSize: '13px', color: 'var(--dsw-alias-state-error-primary)' },
      }, state.error),
      state.progress !== null && h('div', { style: { margin: '0 0 14px' } },
        h('div', {
          role: 'progressbar',
          'aria-valuemin': 0,
          'aria-valuemax': state.progress.total,
          'aria-valuenow': state.progress.done,
          'aria-label': copy.progressBar,
          style: {
            height: '4px',
            borderRadius: '2px',
            overflow: 'hidden',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        }, h('div', {
          style: {
            width: `${state.progress.total === 0 ? 0 : Math.round((state.progress.done / state.progress.total) * 100)}%`,
            height: '100%',
            background: 'var(--dsw-alias-brand-primary)',
            transition: 'width 120ms linear',
          },
        })),
        h('p', {
          role: 'status',
          style: { margin: '6px 0 0', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
        }, fill(copy.progress, { done: state.progress.done, total: state.progress.total }))),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
        h('button', {
          type: 'button',
          disabled: state.pending,
          onClick: closeConfirm,
          style: buttonStyle(false, false),
        }, copy.cancel),
        h('button', {
          type: 'button',
          ref: primaryRef,
          disabled: state.pending,
          onClick: () => { void runConfirm() },
          style: buttonStyle(true, false),
        }, state.pending ? copy.busy : copy.confirm))))
      if (createPortal !== null) return createPortal(overlay, document.body)
      return overlay
    }

    // ---------------------------------------------------------------------
    // Surface 1: the Session row menu entry.
    // ---------------------------------------------------------------------

    /**
     * The row-menu entry. The owner mounts it only inside an open row menu, so
     * the archive test never runs while the menu stays closed.
     *
     * @param props - owner share (row identity), the menu hook, and the archive selector.
     */
    function PurgeMenuItem(props) {
      const sessionId = props.sessionId
      const displayTitle = props.displayTitle
      const useWorkspaces = props.useWorkspaces
      const useMenuOpenState = props.useMenuOpenState
      const copy = React.useMemo(() => copyOf(props.t), [props.t])

      // Standard framework hooks, present on every row-menu occurrence. The
      // fallbacks keep hook order stable if a host release omits one.
      const workspacesHook = typeof useWorkspaces === 'function' ? useWorkspaces : () => false
      const menuStateHook = typeof useMenuOpenState === 'function' ? useMenuOpenState : () => [true, () => {}]
      const archived = workspacesHook(snapshot => snapshot.archivedSessionIds.includes(sessionId))
      const [, setMenuOpen] = menuStateHook()
      if (archived !== true) return null

      return h('button', {
        type: 'button',
        role: 'menuitem',
        'data-dsh-asp': 'menu',
        onClick: () => {
          setMenuOpen(false)
          openConfirm({
            title: copy.confirmOne,
            lines: [displayTitle === '' ? copy.unnamed : displayTitle],
            onConfirm: async () => {
              const outcome = await postJson(ROUTE_DELETE_ONE, { sessionId })
              const result = decodeDeletion(outcome, [sessionId])
              await props.refresh?.()
              const failure = deletionFailure(result, copy)
              if (failure !== null) throw new Error(failure)
            },
          })
        },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          width: '100%',
          padding: '6px 10px',
          border: 0,
          borderRadius: '6px',
          background: 'transparent',
          color: 'var(--dsw-alias-state-error-primary)',
          font: 'inherit',
          fontSize: '13px',
          textAlign: 'left',
          cursor: 'pointer',
        },
      }, h('span', { 'aria-hidden': true }, '🗑'), h('span', null, copy.menu))
    }

    // ---------------------------------------------------------------------
    // Surface 2: the Session manager settings section.
    // ---------------------------------------------------------------------

    /**
     * One row of the manager list. Two columns only — identity and actions —
     * with the archived/active tag leading the title so the state reads before
     * the name does. Workspace and last update drop to a quieter second line
     * inside the identity cell.
     *
     * @param props - row data, the shared column template, selection state, and
     *   the action callbacks.
     */
    function SessionRow(props) {
      const row = props.row
      const copy = props.copy
      const archived = row.archived
      return h('div', {
        role: 'row',
        'aria-label': row.title,
        style: {
          display: 'grid',
          gridTemplateColumns: props.columns,
          alignItems: 'center',
          gap: '10px',
          padding: '8px 10px',
          borderTop: '1px solid var(--dsw-alias-border-l1)',
          fontSize: '13px',
        },
      },
      h('input', {
        type: 'checkbox',
        className: 'asp-check',
        checked: props.checked,
        onChange: event => { props.onToggle(row.id, event.target.checked) },
        'aria-label': row.title,
      }),
      h('div', {
        role: 'cell',
        style: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: '3px' },
      },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
        h('span', { className: 'asp-tag', 'data-on': archived ? '1' : '0' },
          archived ? copy.statusArchived : copy.statusActive),
        h('span', {
          title: `${row.title} · ${row.id}`,
          style: {
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            opacity: archived ? 0.7 : 1,
          },
        }, row.title)),
      h('span', {
        className: 'asp-meta',
        title: `${row.workspaceTitle} · ${row.updatedLabel}`,
        style: {
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
      }, `${row.workspaceTitle} · ${row.updatedLabel}`)),
      h('div', {
        role: 'cell',
        style: { justifySelf: 'end', display: 'flex', alignItems: 'center', gap: '2px', flex: 'none' },
      },
      h('button', {
        type: 'button',
        className: 'asp-iconbtn',
        disabled: props.busy,
        'aria-label': `${archived ? copy.unarchive : copy.archive} ${row.title}`,
        onMouseEnter: event => { showTip(archived ? copy.unarchive : copy.archive, event.currentTarget) },
        onMouseLeave: hideTip,
        onFocus: event => { showTip(archived ? copy.unarchive : copy.archive, event.currentTarget) },
        onBlur: hideTip,
        onClick: () => { props.onToggleArchive(row) },
      }, h(ActionIcon, { name: archived ? 'unarchive' : 'archive' })),
      archived && h('button', {
        type: 'button',
        className: 'asp-iconbtn',
        'data-tone': 'danger',
        disabled: props.busy,
        'aria-label': `${copy.deleteOne} ${row.title}`,
        onMouseEnter: event => { showTip(copy.deleteOne, event.currentTarget) },
        onMouseLeave: hideTip,
        onFocus: event => { showTip(copy.deleteOne, event.currentTarget) },
        onBlur: hideTip,
        onClick: () => { props.onDelete(row) },
      }, h(ActionIcon, { name: 'delete' }))))
    }

    /**
     * Class error boundary: a render failure shows its message instead of
     * blanking the whole Settings content column.
     */
    class SectionBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        console.error('[session-manager] Session manager failed to render:', error)
      }

      render() {
        if (this.state.error !== null) {
          const message = String(this.state.error?.message ?? this.state.error)
          const text = typeof this.props.t === 'function'
            ? this.props.t('renderFailed', { message })
            : `Session manager failed: ${message}`
          return h('div', {
            role: 'alert',
            style: { padding: '16px', fontSize: '13px', color: 'var(--dsw-alias-state-error-primary)' },
          }, text)
        }
        return this.props.children
      }
    }

    /**
     * @param props - forwarded to the real section.
     * @returns the section inside an error boundary.
     */
    function GuardedSection(props) {
      return h(SectionBoundary, { t: props.t }, h(SessionManagerSection, props))
    }

    /**
     * The Settings section. Owns filters, selection, and batch actions.
     *
     * The shell hands this section a scrollable content column, so an
     * unconstrained page would scroll the batch bar out of reach. We instead
     * measure that column, size the section to it, and let only the row list
     * scroll — the title, filters, batch bar, and column header stay put.
     *
     * @param props - the sessions and workspaces services plus the locale translate seat.
     */
    function SessionManagerSection(props) {
      const copy = React.useMemo(() => copyOf(props.t), [props.t])
      const sessions = props.sessions
      const workspaces = props.workspaces

      const listState = React.useSyncExternalStore(
        listener => sessions.list.subscribe(listener),
        () => sessions.list.getSnapshot(),
        () => sessions.list.getSnapshot(),
      )
      const workspaceState = React.useSyncExternalStore(
        listener => workspaces.list.subscribe(listener),
        () => workspaces.list.getSnapshot(),
        () => workspaces.list.getSnapshot(),
      )

      const [nameFilter, setNameFilter] = React.useState('')
      const [workspaceFilter, setWorkspaceFilter] = React.useState('all')
      const [stateFilter, setStateFilter] = React.useState('all')
      const [selected, setSelected] = React.useState(() => new Set())
      const [busy, setBusy] = React.useState(false)
      const [progress, setProgress] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [error, setError] = React.useState(null)

      const rootRef = React.useRef(null)
      const selectAllRef = React.useRef(null)
      const [boxHeight, setBoxHeight] = React.useState(null)

      // The archive set and per-Session Workspace come from the shared snapshot.
      const archived = workspaceState.archivedSessionIds
      const items = workspaceState.items
      const workspaceOf = React.useMemo(() => {
        const map = new Map()
        for (const item of items) {
          for (const sessionId of item.sessionIds) map.set(sessionId, item)
        }
        return map
      }, [items])

      /** Archive membership, shared by the list, the selection, and the rows. */
      const archivedSet = React.useMemo(() => new Set(archived), [archived])

      const workspaceOptions = React.useMemo(() => [
        { value: 'all', label: copy.allWorkspaces },
        ...items.map(item => ({ value: item.workspaceId, label: item.title })),
        { value: '__none__', label: copy.ungrouped },
      ], [items, copy])

      const stateOptions = React.useMemo(() => [
        { value: 'all', label: copy.allStates },
        { value: 'archived', label: copy.onlyArchived },
        { value: 'active', label: copy.onlyActive },
      ], [copy])

      const rows = React.useMemo(() => {
        const needle = nameFilter.trim().toLowerCase()
        const out = []
        for (const id of listState.ids) {
          const summary = listState.byId[id]
          if (summary === undefined) continue
          // Delegated children are hidden rows in the sidebar; keep them out here too.
          if (summary.origin === 'subagent' || summary.parentId !== undefined) continue
          const workspace = workspaceOf.get(id)
          const isArchived = archivedSet.has(id)
          if (stateFilter === 'archived' && !isArchived) continue
          if (stateFilter === 'active' && isArchived) continue
          if (workspaceFilter !== 'all') {
            const key = workspace === undefined ? '__none__' : workspace.workspaceId
            if (key !== workspaceFilter) continue
          }
          const title = summary.title !== undefined && summary.title !== ''
            ? summary.title
            : summary.displayTitle !== '' ? summary.displayTitle : copy.unnamed
          if (needle !== '' && !title.toLowerCase().includes(needle)) continue
          const updated = summary.updatedAt
          out.push({
            id,
            title,
            archived: isArchived,
            workspaceTitle: workspace === undefined ? copy.ungrouped : workspace.title,
            updatedLabel: typeof updated === 'number' && updated > 0
              ? new Date(updated).toLocaleString()
              : '—',
          })
        }
        return out
      }, [listState, archivedSet, workspaceOf, nameFilter, workspaceFilter, stateFilter, copy])

      const visibleIds = rows.map(row => row.id)
      const selectedVisible = visibleIds.filter(id => selected.has(id))
      // A mixed selection resolves per action: archiving skips the archived,
      // restoring and deleting skip the active. The counts make that explicit.
      const selectedActive = selectedVisible.filter(id => !archivedSet.has(id))
      const selectedArchived = selectedVisible.filter(id => archivedSet.has(id))
      const allSelected = visibleIds.length > 0 && selectedVisible.length === visibleIds.length

      /**
       * @param id - row to add or remove.
       * @param on - whether the row joins the selection.
       */
      function toggleOne(id, on) {
        setSelected(previous => {
          const next = new Set(previous)
          if (on) next.add(id)
          else next.delete(id)
          return next
        })
      }

      /** Select or clear every currently visible row. */
      function toggleAll() {
        setSelected(previous => {
          const next = new Set(previous)
          if (allSelected) {
            for (const id of visibleIds) next.delete(id)
          } else {
            for (const id of visibleIds) next.add(id)
          }
          return next
        })
      }

      /**
       * Archive or restore one Session.
       * @param row - the table row.
       */
      async function toggleArchive(row) {
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const service = archived.includes(row.id) ? 'unarchiveSession' : 'archiveSession'
          await workspaces[service](row.id)
          setNotice(row.archived ? fill(copy.noticeUnarchived, { n: 1 }) : fill(copy.noticeArchived, { n: 1 }))
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          setError(message.includes('session-manager: retirement-failed') ? copy.retirementFailed
            : message.includes('session-manager: deletion-in-progress') ? copy.deleting : message)
        } finally {
          setBusy(false)
        }
      }

      /**
       * Ask for confirmation, then delete one archived row.
       * @param row - the table row.
       */
      function deleteOne(row) {
        setError(null)
        setNotice(null)
        openConfirm({
          title: copy.confirmOne,
          lines: [row.title],
          onConfirm: async () => {
            const outcome = await postJson(ROUTE_DELETE_ONE, { sessionId: row.id })
            const result = decodeDeletion(outcome, [row.id])
            if (result.deleted.includes(row.id) || result.pruned.includes(row.id)) {
              setSelected(previous => {
                const next = new Set(previous)
                next.delete(row.id)
                return next
              })
            }
            await refresh()
            setNotice(deletionNotice(result, copy))
            const failure = deletionFailure(result, copy)
            if (failure !== null) throw new Error(failure)
          },
        })
      }

      /**
       * Publish one progress reading to both surfaces: the page's status line and
       * the confirmation dialog that covers it while a bulk action runs.
       * @param next - `{ done, total }`, or null to clear.
       */
      function reportProgress(next) {
        setProgress(next)
        setConfirmProgress(next)
      }

      /**
       * Apply archive or restore to every visible selection, reporting progress
       * after each Session so a long run never looks frozen.
       * @param archive - true to archive, false to restore.
       */
      async function batchToggleArchive(archive) {
        const targets = selectedVisible.filter(id => archivedSet.has(id) !== archive)
        if (targets.length === 0) return
        setBusy(true)
        setError(null)
        setNotice(null)
        reportProgress({ done: 0, total: targets.length })
        let done = 0
        let skipped = 0
        for (const id of targets) {
          try {
            await (archive ? workspaces.archiveSession(id) : workspaces.unarchiveSession(id))
            done += 1
          } catch {
            skipped += 1
          }
          reportProgress({ done: done + skipped, total: targets.length })
        }
        reportProgress(null)
        setBusy(false)
        setNotice(archive ? fill(copy.noticeArchived, { n: done }) : fill(copy.noticeUnarchived, { n: done }))
        if (skipped > 0) setError(fill(copy.noticePartial, { n: skipped }))
      }

      /**
       * Ask for confirmation, then delete every archived Session in the
       * selection.
       *
       * One request carries one Session, so the readout follows the work
       * exactly. A batch of ten only ever advanced it once per ten Sessions —
       * and a selection smaller than a batch advanced it exactly once, after
       * the last removal was already finished. Every reading is followed by a
       * frame, so it is painted before the next request starts, and the
       * finished reading stays on screen while the catalog reloads.
       */
      function batchDelete() {
        const targets = selectedArchived
        if (targets.length === 0) return
        setError(null)
        setNotice(null)
        openConfirm({
          title: copy.confirmTitle,
          lines: rows.filter(row => targets.includes(row.id)).map(row => row.title),
          note: selectedActive.length > 0
            ? fill(copy.confirmSkipActive, { n: selectedActive.length })
            : null,
          onConfirm: async () => {
            const deleted = []
            const pruned = []
            const refused = []
            const failed = []
            setBusy(true)
            reportProgress({ done: 0, total: targets.length })
            await nextPaint()
            try {
              for (let index = 0; index < targets.length; index += 1) {
                const sessionId = targets[index]
                let outcome
                try {
                  outcome = await postJson(ROUTE_DELETE_MANY, { sessionIds: [sessionId] })
                } catch (error) {
                  // One unreachable Session must not abandon the rest.
                  failed.push({ sessionId, message: String(error?.message ?? error) })
                }
                if (outcome !== undefined) {
                  const result = decodeDeletion(outcome, [sessionId])
                  deleted.push(...result.deleted)
                  pruned.push(...result.pruned)
                  refused.push(...result.refused)
                  failed.push(...result.failed)
                  // Failed rows remain selected; only confirmed deletions and
                  // already-gone archive marks leave the selection.
                  if (result.deleted.length > 0 || result.pruned.length > 0) {
                    const gone = new Set([...result.deleted, ...result.pruned])
                    setSelected(previous => {
                      const next = new Set(previous)
                      for (const id of gone) next.delete(id)
                      return next
                    })
                  }
                }
                reportProgress({ done: index + 1, total: targets.length })
                await nextPaint()
              }
              // The finished reading stays up while the catalog reloads.
              await refresh()
            } finally {
              setBusy(false)
              setProgress(null)
              setConfirmProgress(null)
            }

            const result = { deleted: [...new Set(deleted)], pruned: [...new Set(pruned)], failed, refused }
            setNotice(deletionNotice(result, copy))
            const failure = deletionFailure(result, copy)
            if (failure !== null) throw new Error(failure)
          },
        })
      }

      /** Re-read the Host catalog and Workspace rows after a mutation. */
      async function refresh() {
        try {
          await sessions.refresh()
        } catch {}
      }

      // Keep the list fresh when the section opens.
      React.useEffect(() => {
        void refresh()
      }, [])

      // Never leave a tooltip stranded by this page going away.
      React.useEffect(() => hideTip, [])

      // Size the page to the shell's scroll column so only the list scrolls.
      // ResizeObserver watches the host, never the section, so resizing the
      // section cannot feed back into the measurement.
      React.useLayoutEffect(() => {
        const node = rootRef.current
        if (node === null) return undefined
        let host = node.parentElement
        while (host !== null && host !== document.body) {
          const overflowY = window.getComputedStyle(host).overflowY
          if (overflowY === 'auto' || overflowY === 'scroll') break
          host = host.parentElement
        }
        const scroller = host === document.body ? null : host
        const measure = () => {
          if (scroller === null) {
            setBoxHeight(null)
            return
          }
          const style = window.getComputedStyle(scroller)
          const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
          const next = Math.max(240, Math.floor(scroller.clientHeight - padding))
          setBoxHeight(previous => (previous === next ? previous : next))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(scroller ?? node)
        window.addEventListener('resize', measure)
        return () => {
          observer.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [])

      // A header checkbox needs the DOM's third state for "some rows picked".
      React.useEffect(() => {
        const box = selectAllRef.current
        if (box === null) return
        box.indeterminate = selectedVisible.length > 0 && !allSelected
      })

      // A running bulk action reports its own count; anything else falls back
      // to the generic label.
      const busyLabel = progress !== null
        ? fill(copy.progress, { done: progress.done, total: progress.total })
        : busy ? copy.busy : null

      return h('section', {
        ref: rootRef,
        'data-dsh-asp': 'section',
        'aria-label': copy.title,
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          height: boxHeight === null ? '100%' : `${boxHeight}px`,
          minHeight: 0,
          overflow: 'hidden',
          boxSizing: 'border-box',
        },
      },
        h('div', { style: { flex: 'none' } },
          h('h2', { style: { margin: '0 0 4px', fontSize: '16px', fontWeight: 600 } }, copy.title),
          h('p', {
            style: { margin: 0, fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' },
          }, copy.subtitle)),

        // Filters.
        h('div', {
          style: {
            flex: 'none',
            display: 'grid',
            gridTemplateColumns: 'minmax(180px, 1fr) minmax(150px, 0.7fr) 150px',
            gap: '10px',
          },
        },
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
          h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, copy.filterName),
          h('input', {
            type: 'search',
            className: 'asp-field',
            value: nameFilter,
            placeholder: copy.filterNamePlaceholder,
            onChange: event => { setNameFilter(event.target.value) },
          })),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
          h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, copy.filterWorkspace),
          h(FilterSelect, {
            label: copy.filterWorkspace,
            value: workspaceFilter,
            options: workspaceOptions,
            onChange: setWorkspaceFilter,
          })),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
          h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, copy.filterState),
          h(FilterSelect, {
            label: copy.filterState,
            value: stateFilter,
            options: stateOptions,
            onChange: setStateFilter,
          }))),

        // Batch bar. Pinned above the list, so a selection made far down the
        // list still has its actions in reach. It keeps its full height and
        // frame whether or not anything is selected, so the table below never
        // jumps; only the buttons appear and disappear. Each button carries the
        // number of rows it will actually touch, since a mixed selection is
        // skipped rather than widened.
        h('div', {
          style: {
            flex: 'none',
            display: 'flex',
            flexWrap: 'nowrap',
            alignItems: 'center',
            gap: '8px',
            height: '40px',
            boxSizing: 'border-box',
            padding: '0 10px',
            borderRadius: '8px',
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-1)',
            fontSize: '13px',
            overflow: 'hidden',
          },
        },
        h('span', {
          style: {
            flex: '0 1 auto',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: selectedVisible.length === 0
              ? 'var(--dsw-alias-label-secondary)'
              : 'var(--dsw-alias-label-primary)',
          },
        }, selectedVisible.length === 0
          ? fill(copy.totalCount, { n: visibleIds.length })
          : `${fill(copy.selectedCount, { n: selectedVisible.length })} · ${fill(copy.totalCount, { n: visibleIds.length })}`),
        h('div', { style: { flex: 1 } }),
        busyLabel !== null && h('span', {
          role: 'status',
          style: { flex: 'none', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
        }, busyLabel),
        selectedActive.length > 0 && h('button', {
          type: 'button',
          disabled: busy,
          onClick: () => { void batchToggleArchive(true) },
          style: { ...buttonStyle(false, true), flex: 'none' },
        }, `${copy.batchArchive} (${selectedActive.length})`),
        selectedArchived.length > 0 && h('button', {
          type: 'button',
          disabled: busy,
          onClick: () => { void batchToggleArchive(false) },
          style: { ...buttonStyle(false, true), flex: 'none' },
        }, `${copy.batchUnarchive} (${selectedArchived.length})`),
        selectedArchived.length > 0 && h('button', {
          type: 'button',
          disabled: busy,
          onClick: batchDelete,
          style: { ...buttonStyle(false, true), flex: 'none', color: 'var(--dsw-alias-state-error-primary)' },
        }, `${copy.batchDelete} (${selectedArchived.length})`)),

        notice !== null && h('p', {
          role: 'status',
          style: {
            flex: 'none',
            margin: 0,
            fontSize: '13px',
            color: 'var(--dsw-alias-state-success-primary)',
          },
        }, notice),
        error !== null && h('p', {
          role: 'alert',
          style: {
            flex: 'none',
            margin: 0,
            fontSize: '13px',
            color: 'var(--dsw-alias-state-error-primary)',
          },
        }, error),

        // Table: a fixed header over the only scrolling region.
        h('div', {
          role: 'table',
          'aria-label': copy.title,
          style: {
            flex: '1 1 auto',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: '8px',
            overflow: 'hidden',
          },
        },
        h('div', {
          role: 'row',
          style: {
            flex: 'none',
            display: 'grid',
            gridTemplateColumns: COLUMNS,
            alignItems: 'center',
            gap: '10px',
            padding: '8px 10px',
            fontSize: '12px',
            fontWeight: 600,
            color: 'var(--dsw-alias-label-secondary)',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        },
        h('input', {
          type: 'checkbox',
          className: 'asp-check',
          ref: selectAllRef,
          checked: allSelected,
          onChange: toggleAll,
          disabled: visibleIds.length === 0 || busy,
          'aria-label': copy.selectAll,
        }),
        h('span', { role: 'columnheader' }, copy.colSession),
        h('span', { role: 'columnheader', style: { justifySelf: 'end' } }, copy.colActions)),

        h('div', {
          role: 'rowgroup',
          onScroll: hideTip,
          style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' },
        },
        listState.phase === 'pending'
          ? h('div', {
            style: { padding: '14px', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' },
          }, copy.loading)
          : rows.length === 0
            ? h('div', {
              style: { padding: '14px', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' },
            }, copy.empty)
            : rows.map(row => h(SessionRow, {
              key: row.id,
              row,
              copy,
              columns: COLUMNS,
              checked: selected.has(row.id),
              busy,
              onToggle: toggleOne,
              onToggleArchive: target => { void toggleArchive(target) },
              onDelete: target => { deleteOne(target) },
            }))),

        // Rendered here rather than in the overlay slot: the tooltip is
        // positioned fixed, so it escapes this column's clipping, and living in
        // the same tree keeps it in step with the buttons that anchor it.
        h(Tooltip)))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register('session-manager', DICTIONARY),
          'session-manager: dictionaries',
        )
        const t = ctx.locale.bind('session-manager')
        ctx.effect(() => {
          const disposeMenu = ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
            name: 'sidebar.workspaces.session.menu.item',
            // Distinct from the `settings.section` id below: the two slots are
            // separate namespaces, but sharing a label would make a slot lookup
            // during debugging ambiguous.
            id: 'session-manager-menu',
            order: 700,
            locale: 'session-manager',
            label: () => t('menu'),
          }, props => h(PurgeMenuItem, {
            ...props,
            refresh: () => {
              const sessions = ctx.get('sessions')
              if (sessions !== undefined) sessions.refresh().catch(() => {})
            },
          })))

          const disposeSection = ctx.slots.inject('settings.section', () => {
            const sessions = ctx.get('sessions')
            const workspaces = ctx.get('workspaces')
            // Without both catalogs the manager has nothing to list.
            if (sessions === undefined || workspaces === undefined) return () => {}
            return ctx.slots.register({
              name: 'settings.section',
              id: 'session-manager',
              order: 18,
              locale: 'session-manager',
              label: () => t('sectionNav'),
            }, props => h(GuardedSection, {
              sessions,
              workspaces,
              t: props.t,
            }))
          })

          const disposeDialog = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'session-manager-dialog',
            order: 900,
            locale: 'session-manager',
          }, props => h(ConfirmDialog, { t: props.t })))

          const disposeIcon = ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
            name: 'settings.section.icon',
            // The shell addresses these by the matching `settings.section` id.
            id: 'session-manager',
            order: 18,
          }, props => h(SessionListIcon, { size: props.size })))

          return () => {
            disposeMenu()
            disposeSection()
            disposeDialog()
            disposeIcon()
          }
        }, 'session-manager: row menu, manager section, nav icon, confirmation')
      },
    }
  },
})
