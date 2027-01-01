/**
 * Request meter — one clickable reading in the composer dock or session header.
 *
 * While a model request runs it reports that request's first-chunk latency and
 * total time; once the conversation settles it falls back to a session summary
 * (the median first-chunk latency). Clicking opens an in-memory list of the last
 * few requests. Readings are not written to disk or the session log; after a reload,
 * the history and summary are rebuilt from the loaded Session event window.
 * Only the selected position is persisted, through the Host configuration service.
 *
 * The figures come from the Session event window — the same durable boundaries
 * the host's session-statistics fold uses — so they are the request's real
 * first-chunk latency and wall time, not a client-side estimate.
 *
 * @module @relaxcoder/dsh-request-meter/client
 */
window.__ModuleLoader__.load({
  id: '@relaxcoder/dsh-request-meter',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const NS = 'request-meter'
    const CONFIG_ENTRY = 'request-meter'
    const POSITIONS = ['composer', 'header']
    /** Hover delay before a tooltip appears, matching the host's dock pills. */
    const TOOLTIP_DELAY_MS = 200
    /** How long a finished reading stays readable before the summary returns. */
    const HOLD_MS = 3000
    /** Refresh cadence before durations switch to whole seconds. */
    const TICK_MS = 200
    /** A first chunk at or beyond this reads amber. */
    const SLOW_MS = 10000
    /** A first chunk at or beyond this reads red. */
    const LATE_MS = 20000
    /** Remembered requests, newest first. */
    const HISTORY_LIMIT = 10
    // Display heuristics, not limits on what a model or provider can generate.
    const MAX_TPS = 5000
    const MIN_DECODE_MS = 50
    const SHORT_DECODE_MS = 250
    const ROUTE_LIMIT = 8
    const SAMPLE_LIMIT = 9
    /**
     * Reserved inline size: wide enough for the longest ordinary two-figure
     * reading, so the row never reflows as numbers grow a digit. In em, so a
     * larger Settings font size widens the reserve in step with the type instead
     * of clipping the reading.
     */
    const RESERVED_WIDTH = 'min(15em, 38vw)'
    /**
     * Everything both halves of the reserve need. `em` resolves against the
     * element's OWN font-size, so the invisible spacer and the pill must carry
     * the same type scale: without it the two halves differ and the neighbouring
     * pills drift by half the difference.
     */
    const RESERVED_STYLE = {
      width: RESERVED_WIDTH,
      flexShrink: 0,
      fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
      lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
    }
    /** The state dot's diameter. */
    const DOT_SIZE = '6px'
    /** Distance between the dialog and the pill that opened it. */
    const PANEL_GAP = 8
    /** Below this much headroom the dialog opens downward instead. */
    const PANEL_MIN_ABOVE = 220
    /**
     * Requests younger than this are labelled with their wall clock. Ten rows
     * often land inside one minute, where an age label repeats verbatim down the
     * whole column ("3 分钟前" ×9 measured); a clock reading stays distinct, never
     * goes stale, and half an hour is still easy to subtract by eye. Older rows
     * read as an age again, which is easier than doing arithmetic on yesterday.
     */
    const CLOCK_WINDOW_MS = 30 * 60 * 1000

    // Band colours for the dot, plus the quiet reading colours the host's dock
    // pills use. The dot is the only always-coloured element: a figure joins the
    // band only once it leaves the normal range.
    const COLOR_GOOD = 'var(--dsw-alias-state-success-primary)'
    const COLOR_WARN = 'var(--dsw-alias-state-warn-label)'
    const COLOR_BAD = 'var(--dsw-alias-state-error-primary)'
    const COLOR_LABEL = 'var(--dsw-alias-label-tertiary)'
    const COLOR_VALUE = 'var(--dsw-alias-label-secondary)'
    const COLOR_IDLE = 'var(--dsw-alias-state-idle-primary)'

    /**
     * Runtime copy for the reading. The Client locale service owns this
     * dictionary; the bundle's locale/*.json files only carry Host-side plugin
     * display metadata.
     */
    const DICTIONARY = {
      zh: {
        waiting: '请求中',
        retry: '重试中',
        tools: '工具执行中',
        compaction: '上下文压缩中',
        processing: '处理中',
        turnTime: '本轮 {time}',
        unmeasured: '暂无首字',
        failed: '失败',
        cancelled: '已取消',
        interrupted: '中断',
        incomplete: '未完成',
        retries: '重试×{count}',
        timeout: '请求超时',
        rateLimit: '请求限流',
        network: '网络异常',
        auth: '鉴权失败',
        unavailable: '服务不可用',
        unknownError: '原因未知',
        first: '首字',
        total: '总',
        median: '中位首字',
        hintSummary: '最近 {count} 次请求，中位首字 {value}',
        samples: '已结束：首字 {first}/{count} · 可靠测速 {valid}/{count}',
        panelTitle: '最近 {count} 次请求',
        panelNoRows: '最近请求',
        panelEmpty: '还没有完成的请求',
        live: '进行中',
        // The heading names the unit once; the cells below it carry bare numbers,
        // so a column of ten figures reads as a column and not as ten repetitions
        // of "tps". It stays untranslated on purpose: TPS is the unit's name, and
        // both languages spell it the same way.
        tpsHead: 'TPS',
        minutesAgo: '{count} 分钟前',
        hoursAgo: '{count} 小时前',
        daysAgo: '{count} 天前',
        unitSecond: '秒',
        unitMinute: '分',
        tpsUnknown: '—',
        tpsHint: '≈：速度仅供参考。—：无法可靠测速。悬停在读数上可查看原因。',
        noUsage: '缺少有效输出用量',
        noFirst: '未测到首字',
        short: '生成时间较短',
        burst: '输出集中到达',
        unusual: '测速样本异常',
        speedRetry: '请求发生过重试',
        speedIncomplete: '请求未正常完成',
        invalid: '缺少有效生成时段',
        displaySettings: '显示设置',
        positionLabel: '胶囊位置',
        composerPosition: '输入框下方',
        headerPosition: '对话顶部右侧',
        positionHint: '只在所选位置显示，保存后应用于当前配置下的所有会话。',
        moveToComposer: '移到输入框下方',
        moveToHeader: '移到对话顶部右侧',
        save: '保存',
        saving: '正在保存…',
        saved: '已保存',
        settingsLoading: '正在读取配置…',
        settingsUnavailable: '当前环境未提供此插件的配置，暂时无法修改。',
        settingsReadonly: '当前配置只读，无法修改。',
        saveRefused: '保存未成功：配置可能已被其他页面修改，或此修改被更高层配置覆盖。请重新选择后重试。',
        saveFailed: '保存失败：{reason}',
      },
      en: {
        waiting: 'waiting',
        retry: 'retrying',
        tools: 'running tools',
        compaction: 'compacting context',
        processing: 'processing',
        turnTime: 'turn {time}',
        unmeasured: 'no first chunk',
        failed: 'failed',
        cancelled: 'cancelled',
        interrupted: 'interrupted',
        incomplete: 'incomplete',
        retries: 'retry ×{count}',
        timeout: 'Request timed out',
        rateLimit: 'Rate limited',
        network: 'Network error',
        auth: 'Authentication failed',
        unavailable: 'Service unavailable',
        unknownError: 'Unknown cause',
        first: 'first',
        total: 'total',
        median: 'median first',
        hintSummary: 'Last {count} requests, median first chunk {value}',
        samples: 'Ended: first chunk {first}/{count} · reliable TPS {valid}/{count}',
        panelTitle: 'Last {count} requests',
        panelNoRows: 'Recent requests',
        panelEmpty: 'No completed requests yet',
        live: 'running',
        tpsHead: 'TPS',
        minutesAgo: '{count}m ago',
        hoursAgo: '{count}h ago',
        daysAgo: '{count}d ago',
        unitSecond: 's',
        unitMinute: 'm',
        tpsUnknown: '—',
        tpsHint: '≈: low confidence. —: no reliable speed. Hover over a reading for details.',
        noUsage: 'No valid output token count',
        noFirst: 'No first chunk recorded',
        short: 'Short generation window',
        burst: 'Output arrived in a burst',
        unusual: 'Unusual speed sample',
        speedRetry: 'Request was retried',
        speedIncomplete: 'Request did not finish normally',
        invalid: 'No valid generation window',
        displaySettings: 'Display settings',
        positionLabel: 'Capsule position',
        composerPosition: 'Below composer',
        headerPosition: 'Conversation header right',
        positionHint: 'Show in one position only. Saving applies to all sessions in this profile.',
        moveToComposer: 'Move below the composer',
        moveToHeader: 'Move to the right of the conversation header',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved',
        settingsLoading: 'Loading configuration…',
        settingsUnavailable: 'Configuration for this plugin is unavailable in this environment.',
        settingsReadonly: 'This configuration is read-only.',
        saveRefused: 'Not saved: another page may have changed the configuration, or a higher layer overrides it. Select again and retry.',
        saveFailed: 'Could not save: {reason}',
      },
    }

    /** Fill `{name}` placeholders in one message. */
    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole))
    }

    /**
     * What the switch reads when this deployment has no settings provider at all.
     * Frozen and silent, so it is safe as an always-on subscription and never
     * claims a position it cannot write.
     */
    const NO_PREFERENCES_VALUE = Object.freeze({ status: 'unavailable', value: undefined, revision: undefined, writable: false })
    const NO_PREFERENCES = Object.freeze({
      // The same object every time: a snapshot that changes identity on every read
      // would re-render forever under the host's store.
      getSnapshot: () => NO_PREFERENCES_VALUE,
      subscribe: () => () => {},
    })

    /** The Host owns accepted values and persistence; this bridge only follows its shared form. */
    function positionPreferences() {
      const unavailable = { status: 'unavailable', value: undefined, revision: undefined, writable: false }
      let snapshot = unavailable
      let form
      const listeners = new Set()
      const publish = (next) => {
        if (next === snapshot) return
        snapshot = next
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach(next) {
          form = next
          const refresh = () => { publish(next.getSnapshot()) }
          const off = next.subscribe(refresh)
          refresh()
          return () => {
            off()
            if (form === next) { form = undefined; publish(unavailable) }
          }
        },
        async save(position, revision) {
          if (!POSITIONS.includes(position)) throw new Error('Invalid capsule position')
          if (form === undefined || snapshot.status !== 'ready' || !snapshot.writable) return false
          return form.mutate([{ op: 'set', path: ['position'], value: position }], revision)
        },
      }
    }

    /**
     * The details page form: pick a position, then save. Deliberately staged —
     * this is the page a reader lands on when they want to understand the setting,
     * so it explains the choice and names both positions in full.
     */
    function PositionSettings({ preferences, t }) {
      const snapshot = React.useSyncExternalStore(preferences.subscribe, preferences.getSnapshot, preferences.getSnapshot)
      const accepted = snapshot.value?.position
      const ready = snapshot.status === 'ready' && POSITIONS.includes(accepted)
      const [draft, setDraft] = React.useState(null)
      const [pending, setPending] = React.useState(false)
      const [feedback, setFeedback] = React.useState(null)
      const busy = React.useRef(false)
      const mounted = React.useRef(true)
      const id = React.useId()
      React.useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])
      const chosen = draft?.position ?? accepted ?? 'composer'
      const disabled = !ready || !snapshot.writable || pending
      const save = async (position, revision) => {
        if (busy.current || disabled) return
        busy.current = true
        setPending(true)
        setFeedback(null)
        try {
          const ok = await preferences.save(position, revision)
          if (!mounted.current) return
          if (ok) { setDraft(null); setFeedback({ error: false, text: t('saved') }) }
          else {
            // Keep the choice, but a deliberate retry must capture the refreshed revision.
            setDraft(null)
            setFeedback({ error: true, text: t('saveRefused') })
          }
        } catch (error) {
          if (mounted.current) setFeedback({ error: true, text: fill(t('saveFailed'), { reason: error instanceof Error ? error.message : String(error) }) })
        } finally {
          busy.current = false
          if (mounted.current) setPending(false)
        }
      }
      const positionName = (position) => position === 'composer' ? t('composerPosition') : t('headerPosition')
      const status = pending ? t('saving') : feedback?.text ?? (
        snapshot.status === 'loading' ? t('settingsLoading') : !ready ? t('settingsUnavailable') : !snapshot.writable ? t('settingsReadonly') : null
      )
      const message = status === null ? null : h('div', {
        key: 'status',
        className: 'request-meter__settingsStatus',
        role: feedback?.error ? 'alert' : 'status',
      }, status)
      return h('form', {
        className: 'request-meter__settings',
        onSubmit: (event) => { event.preventDefault(); void save(chosen, draft?.revision ?? snapshot.revision) },
      }, [
        h('h3', { key: 'title' }, t('displaySettings')),
        h('fieldset', { key: 'choices', disabled }, [
          h('legend', { key: 'legend' }, t('positionLabel')),
          ...POSITIONS.map(position => h('label', { key: position }, [
            h('input', {
              type: 'radio', name: id, value: position, checked: chosen === position,
              onChange: () => {
                setDraft({ position, revision: snapshot.revision })
                setFeedback(null)
              },
            }), positionName(position),
          ])),
        ]),
        h('p', { key: 'hint', className: 'request-meter__settingsHint' }, t('positionHint')),
        h('button', { key: 'save', type: 'submit', disabled: disabled || chosen === accepted }, pending ? t('saving') : t('save')),
        message,
      ])
    }

    /**
     * Close a popup when a pointer goes down outside it.
     *
     * This is the one behaviour borrowed from the host's dock pills, reimplemented
     * rather than required: a Harness Client package changes without notice, and a
     * throwing import blanks the slot entry. Both refs are checked, because the
     * dialog is portalled away from the pill that opened it.
     */
    function useDismissOnOutsidePointer(rootRef, panelRef, active, setOpen) {
      React.useEffect(() => {
        if (!active) return undefined
        const onDown = (event) => {
          const target = event.target
          if (panelRef.current !== null && panelRef.current.contains(target)) return
          if (rootRef.current !== null && rootRef.current.contains(target)) return
          setOpen(false)
        }
        document.addEventListener('pointerdown', onDown, true)
        return () => { document.removeEventListener('pointerdown', onDown, true) }
      }, [active, rootRef, panelRef, setOpen])
    }

    /**
     * A one-line explanation above its anchor: appears after a short hover or
     * focus delay, and disappears when either ends.
     *
     * @param props - `label`, the text to show; `disabled`, which suppresses it
     *   while another surface is already explaining the same thing.
     */
    function Tooltip({ label, disabled, children }) {
      const anchorRef = React.useRef(null)
      const timerRef = React.useRef(null)
      const tipRef = React.useRef(null)
      const [at, setAt] = React.useState(null)

      const cancel = () => {
        if (timerRef.current === null) return
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      const hide = () => {
        cancel()
        setAt(null)
      }
      const show = () => {
        if (disabled) return
        cancel()
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          const rect = anchorRef.current === null ? null : anchorRef.current.getBoundingClientRect()
          if (rect === null) return
          // Centred over the anchor, then pulled inside the viewport so a pill at
          // the right edge cannot push its own tooltip off-screen.
          const half = 90
          setAt({
            left: Math.round(Math.min(Math.max(rect.left + rect.width / 2, half + 8), window.innerWidth - half - 8)),
            top: Math.round(rect.top < 60 ? rect.bottom + 6 : rect.top - 6),
            below: rect.top < 60,
          })
        }, TOOLTIP_DELAY_MS)
      }
      React.useEffect(() => cancel, [])
      // Opening the dialog supersedes the explanation it was about to give.
      React.useEffect(() => {
        if (disabled) hide()
      }, [disabled])
      React.useEffect(() => {
        if (at === null || tipRef.current === null) return
        const rect = tipRef.current.getBoundingClientRect()
        const half = rect.width / 2
        const left = Math.max(half + 12, Math.min(at.left, window.innerWidth - half - 12))
        const top = at.below
          ? Math.max(12, Math.min(at.top, window.innerHeight - rect.height - 12))
          : Math.max(rect.height + 12, Math.min(at.top, window.innerHeight - 12))
        if (left !== at.left || top !== at.top) setAt({ ...at, left, top })
      }, [at])

      return h(React.Fragment, null,
        h('span', {
          ref: anchorRef,
          className: 'request-meter__tipAnchor',
          onMouseEnter: show,
          onMouseLeave: hide,
          onFocus: show,
          onBlur: hide,
        }, children),
        at === null ? null : ReactDOM.createPortal(h('div', {
          ref: tipRef,
          role: 'tooltip',
          className: 'request-meter__tip',
          style: { left: `${at.left}px`, top: `${at.top}px`, transform: at.below ? 'translateX(-50%)' : undefined },
        }, label), document.body))
    }

    /** The panel's heading glyph: a small clock, drawn here rather than imported. */
    function ClockIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, fill: 'none' },
        h('circle', { cx: 8, cy: 8, r: 6.2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M8 4.7V8l2.2 1.4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    /** The panel's standing legend glyph. */
    function QuestionIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, fill: 'none' },
        h('circle', { cx: 8, cy: 8, r: 6.2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M6.3 6.1a1.75 1.75 0 1 1 2.5 1.6c-.5.25-.8.7-.8 1.25v.3', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('circle', { cx: 8, cy: 11.7, r: 0.8, fill: 'currentColor' }))
    }

    /**
     * The position switch's glyph: the conversation header's top edge, and one
     * arrow that points where the press sends the pill.
     *
     * The bar never moves — it is the header, and the header stays at the top of
     * the conversation whatever the pill is doing. Only the arrow flips: up means
     * "into the header", down means "out of it, back under the composer". A single
     * arrow rather than a swap pair, because in any one moment only one of the two
     * directions is the truth, and an icon that always shows both says nothing.
     */
    function PositionIcon({ up }) {
      const stroke = { stroke: 'currentColor', strokeWidth: 1.3 }
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, fill: 'none',
        'data-arrow': up ? 'up' : 'down',
      },
      h('path', { d: 'M3.2 3.4h9.6', ...stroke, strokeLinecap: 'round' }),
      // The shaft keeps its span in both directions, so the glyph occupies the
      // same box either way and the button never nudges the row it sits in.
      h('path', { d: up ? 'M8 13.6V7.2' : 'M8 7.2V13.6', ...stroke, strokeLinecap: 'round' }),
      h('path', {
        d: up ? 'M5 10.2 8 7.2l3 3' : 'M5 10.6 8 13.6l3-3',
        ...stroke, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /**
     * Whether one stream chunk is the model's first output token.
     * Mirrors the Host's own latency predicate so both sides agree.
     */
    function isTokenDelta(chunk) {
      switch (chunk.type) {
        case 'text-delta':
        case 'reasoning-delta':
          return chunk.text !== ''
        case 'tool-call-delta':
          return chunk.argumentsDelta !== '' || chunk.name !== undefined
        default:
          return false
      }
    }

    // Only the durable stream can prove output was spread across time. Live
    // frames may be missing, replayed, or still present beside the same message.
    // Cache scalar facts by immutable stream identity, never its text or args.
    const streamFacts = new WeakMap()
    function outputTiming(records) {
      if (!Array.isArray(records)) return { first: null, last: null }
      const known = streamFacts.get(records)
      if (known) return known
      let first = null, last = null, invalid = false
      function observe(time) {
        if (!Number.isFinite(time) || (last !== null && time < last)) { invalid = true; return }
        first ??= time
        last = time
      }
      for (const record of records) {
        if (record.type === 'chunk') {
          if (isTokenDelta(record.chunk)) observe(record.time)
          continue
        }
        const tool = record.type === 'tool-call-chunks'
        if (tool && record.name !== undefined) observe(record.time0)
        const fragments = tool ? record.args : record.texts
        if (!Array.isArray(fragments)) continue
        let time = record.time0
        for (let index = 0; index < fragments.length; index += 1) {
          if (index > 0) time += record.dt?.[index - 1]
          if (fragments[index] !== '') observe(time)
        }
      }
      const facts = { first, last, invalid }
      streamFacts.set(records, facts)
      return facts
    }

    /** Output tokens one usage report carries, or null when it carries none. */
    function outputTokensOf(usage) {
      if (usage === null || typeof usage !== 'object') return null
      const value = usage.outputTokens
      return Number.isSafeInteger(value) && value > 0 ? value : null
    }

    // Decide once per completed row, not on each render. A low-confidence
    // figure is still this call's measured quotient, never a substituted rate.
    const unavailable = reason => ({ kind: 'unavailable', rate: null, reason })
    function measureSpeed(row, routes) {
      if (row.outcome !== 'success') return unavailable('incomplete')
      if (row.retries) return unavailable('retry')
      if (row.first === null) return unavailable('noFirst')
      if (row.tokens === null) return unavailable('noUsage')
      const total = row.end - row.start
      const decode = row.end - row.first
      if (!Number.isFinite(total) || !Number.isFinite(decode) || decode <= 0 || decode > total ||
          row.timing.invalid || row.timing.last > row.end) return unavailable('invalid')
      if (decode < MIN_DECODE_MS) return unavailable('short')
      const rate = row.tokens / (decode / 1000)
      if (rate > MAX_TPS) return unavailable('unusual')
      const spread = row.timing.last - row.timing.first
      if (row.timing.first === null || spread < Math.max(10, decode / 10)) return unavailable('burst')

      // Scope the reference to this binding and exact provider/model. Keep it
      // separate from the ten visible rows, and never seed it with an exception.
      const route = row.provider && row.model ? JSON.stringify([row.provider, row.model]) : null
      const samples = routes.get(route) ?? []
      const shortShare = decode < total * 0.2
      const tinyShare = decode < total * 0.05
      if (shortShare || decode < SHORT_DECODE_MS || rate > 1000) {
        const prior = samples.filter(sample => sample.end < row.end)
        const median = prior.length >= 3 ? medianOf(prior.map(sample => sample.rate)) : null
        if (median !== null && rate > median * (tinyShare ? 2 : 4)) return unavailable('unusual')
        if (tinyShare && median === null) return { kind: 'uncertain', rate, reason: 'unusual' }
      }
      if (decode < SHORT_DECODE_MS) return { kind: 'uncertain', rate, reason: 'short' }
      if (spread < decode / 2) return { kind: 'uncertain', rate, reason: 'burst' }
      if (rate > 1000 || (shortShare && rate > 400)) {
        return { kind: 'uncertain', rate, reason: 'unusual' }
      }
      if (route && !shortShare && !samples.some(s => s.turn === row.turn && s.step === row.step)) {
        samples.push({ turn: row.turn, step: row.step, end: row.end, rate })
        if (samples.length > SAMPLE_LIMIT) samples.shift()
        routes.delete(route)
        routes.set(route, samples)
        if (routes.size > ROUTE_LIMIT) routes.delete(routes.keys().next().value)
      }
      return { kind: 'valid', rate, reason: null }
    }

    /** One rate at the reading's own precision: wholes, tenths below ten. */
    function formatTps(rate) {
      return rate >= 10 ? String(Math.round(rate)) : rate.toFixed(1)
    }

    /** Median of the given samples, or null for none. */
    function medianOf(values) {
      if (values.length === 0) return null
      const sorted = [...values].sort((left, right) => left - right)
      const middle = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    }

    /**
     * Format one duration: tenths below a minute, then minutes and seconds.
     *
     * The units are a parameter because the two surfaces read in different
     * registers. The list's figures sit under English column headings (`TPS`), so
     * they use the short forms (`8.2s`, `1m30s`) whatever the UI language; the
     * pill's figures are glued to Chinese labels (`首字`, `总`) and keep `秒`/`分`.
     */
    function formatDuration(ms, unitSecond, unitMinute) {
      const clamped = Math.max(0, ms === null || ms === undefined ? 0 : ms)
      const seconds = clamped / 1000
      // Round before choosing the form, not after: 59.96s rounded to "60s" would
      // print a figure the minute form exists to avoid, and 9.96s would print
      // "10.0s" beside rows that say "10s".
      const tenth = Math.round(seconds * 10) / 10
      if (tenth < 10) return tenth.toFixed(1) + unitSecond
      const whole = Math.round(seconds)
      if (whole < 60) return String(whole) + unitSecond
      return Math.floor(whole / 60) + unitMinute + String(whole % 60).padStart(2, '0') + unitSecond
    }

    /** The list reads in the table's own register: English units, under `TPS`. */
    const LIST_SECOND = 's'
    const LIST_MINUTE = 'm'

    /** Colour of one latency band: green, amber, red; quiet when unmeasured. */
    function levelColor(ms) {
      if (ms === null || ms === undefined) return COLOR_IDLE
      if (ms < SLOW_MS) return COLOR_GOOD
      return ms < LATE_MS ? COLOR_WARN : COLOR_BAD
    }

    /**
     * Colour of a time figure: the quiet reading colour until the band turns, so
     * only a slow request is coloured in.
     */
    function figureColor(ms) {
      if (ms === null || ms === undefined || ms < SLOW_MS) return COLOR_VALUE
      return ms < LATE_MS ? COLOR_WARN : COLOR_BAD
    }

    /**
     * Colour of a first-chunk figure in the list: all three bands the pill's dot
     * already speaks — green while the first chunk is quick, amber from 10s, red
     * from 20s. The dash of a request whose first chunk never arrived stays
     * neutral: that is a missing measurement, not a state.
     */
    function bandColor(ms) {
      return ms === null || ms === undefined ? COLOR_VALUE : levelColor(ms)
    }

    const IDLE_READING = { visible: false, phase: 'idle', firstMs: null, totalMs: null, history: [], stats: null }

    function sameReading(left, right) {
      return left.visible === right.visible
        && left.phase === right.phase
        && left.firstMs === right.firstMs
        && left.totalMs === right.totalMs
        && left.waitMs === right.waitMs
        && left.stats === right.stats
        && left.history === right.history
    }

    // Never retain failure messages, URLs or provider payloads in the reading.
    function failureKind(failure) {
      const code = failure?.code
      if (['TIMEOUT', 'HTTP_408', 'HTTP_504'].includes(code)) return 'timeout'
      if (['RATE_LIMIT', 'HTTP_429'].includes(code)) return 'rateLimit'
      if (['AUTH', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'HTTP_401', 'HTTP_403'].includes(code)) return 'auth'
      if (['TRANSPORT', 'STREAM_CLOSED'].includes(code)) return 'network'
      if (code === 'SERVER' || /^HTTP_5\d\d$/.test(code)) return 'unavailable'
      if (Number.isInteger(failure?.status)) return failureKind({ code: `HTTP_${failure.status}` })
      return 'unknown'
    }

    function closeStep(row, time, outcome, errorKind = null) {
      // An attempt alone is not a retry. Two failed attempts prove a resend
      // even for recovery paths that never publish an llm/retry event.
      const retries = Math.max(row.retries, row.attempts - 1)
      return { ...row, end: time, hideAt: time + HOLD_MS, retry: null, outcome, errorKind, retries }
    }

    // DSH may close the step before publishing the turn's terminal reason.
    // Never reclassify a finished message because of a later tool/turn failure.
    function closeTurn(row, event) {
      const { turn, reason } = event.data
      if (!row || row.turn !== turn || row.outcome !== 'unknown') return row
      const closed = row.end === null ? closeStep(row, event.time, 'unknown') : row
      if (reason?.kind === 'aborted') return { ...closed, outcome: 'cancelled' }
      if (reason?.kind === 'interrupted' || reason?.kind === 'forked') return { ...closed, outcome: 'interrupted' }
      if (reason?.kind === 'error') return { ...closed, outcome: 'failed', errorKind: failureKind(reason.error) }
      return closed
    }

    /**
     * Fold one Session event into the request row.
     * @param row - current row, or null before a step started.
     * @param entry - one event-window entry.
     * @returns the row after this event.
     */
    function fold(row, entry) {
      const event = entry.event
      if (event.type === 'assistant/live-chunk') {
        if (row === null || row.end !== null) return row
        if (event.data.turn !== row.turn || event.data.step !== row.step) return row
        const chunk = event.data.chunk
        // The usage report trails the last token, so it is the earliest carrier
        // of the count; the message event repeats it.
        if (chunk.type === 'usage') {
          const tokens = outputTokensOf(chunk.usage)
          return tokens === null ? row : { ...row, tokens }
        }
        if (!isTokenDelta(chunk)) return row
        const first = row.first === null ? event.time : row.first
        // Only a token produced *after* the retry began ends the retry: a retry
        // that follows partial output would otherwise clear its own state on the
        // token that was already there.
        const retry = row.retry !== null && event.time > row.retry.since ? null : row.retry
        if (first === row.first && retry === row.retry) return row
        return { ...row, first, retry }
      }
      switch (event.type) {
        case 'session/end-seed':
        case 'turn/start':
          return null
        case 'step/start':
          return {
            turn: event.data.turn,
            step: event.data.step,
            start: event.time,
            first: null,
            end: null,
            hideAt: 0,
            retry: null,
            retries: 0,
            attempts: 0,
            attemptFirst: null,
            outcome: 'unknown',
            errorKind: null,
            provider: null,
            model: null,
            tokens: null,
          }
        case 'assistant/attempt': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          // A failed attempt's live frames retire at settlement. Keep its first
          // output from the durable stream, like the Host's statistics fold, but
          // never let its usage leak into a later attempt on the same step.
          const attemptFirst = row.attemptFirst ?? outputTiming(event.data.stream).first
          return { ...row, first: attemptFirst, attemptFirst, attempts: row.attempts + 1, tokens: null }
        }
        case 'assistant/message': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          const timing = outputTiming(event.data.stream)
          const tokens = outputTokensOf(event.data.usage)
          const source = event.data.message?.source
          return {
            ...closeStep(row, event.time, event.data.interrupted ? 'interrupted' : 'success'),
            first: row.attemptFirst ?? timing.first,
            timing,
            // A prior non-message attempt followed by this message is a resend,
            // even when a retry policy didn't publish its own retry events.
            retries: Math.max(row.retries + (row.pendingRetry ? 1 : 0), row.attempts),
            provider: typeof source?.provider === 'string' ? source.provider : null,
            model: typeof source?.model === 'string' ? source.model : null,
            tokens,
          }
        }
        case 'llm/retry': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          // A chain of attempts is one wait, so the clock starts at the first
          // failure and keeps running through every later one.
          return {
            ...row, tokens: null,
            retry: row.retry ?? { since: event.time },
            pendingRetry: true,
          }
        }
        case 'llm/retry-started':
          // The retry *beginning* is not the retry *ending*. Clearing here is what
          // made the state last only the backoff (median 0.5s) while the retried
          // request was still in flight for up to a minute; it now clears when the
          // retried attempt produces a token.
          if (!row?.pendingRetry || row.end !== null || row.turn !== event.data.turn || row.step !== event.data.step) return row
          return { ...row, pendingRetry: false, retries: row.retries + 1 }
        case 'step/end': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          return closeStep(row, event.time, 'unknown')
        }
        case 'turn/end':
          return closeTurn(row, event)
        default:
          return row
      }
    }

    // Activity is independent of the last message: dispatch happens *after*
    // assistant/message, while a standalone compaction has no step at all.
    const noActivity = { turn: null, turnAt: null, step: null, tools: null, compact: null }
    function activityAfter(active, event, live, observedManual) {
      const { data, type, time } = event
      switch (type) {
        case 'session/end-seed': return noActivity
        case 'turn/start': return { ...noActivity, turn: data.turn, turnAt: time }
        case 'turn/end': return active.turn === data.turn ? noActivity : active
        case 'step/start':
          return { ...noActivity, turn: data.turn, step: data.step,
            turnAt: active.turn === data.turn ? active.turnAt : null }
        case 'step/end':
          if (active.turn !== data.turn || active.step !== data.step) return active
          return { ...active, step: null, tools: null }
        case 'tool/call':
        case 'tool/result': {
          if (active.turn !== data.turn || active.step !== data.step || active.step === null) return active
          const opening = type === 'tool/call'
          const id = opening ? data.callId : data.message?.source?.callId
          if (!id || Boolean(active.tools?.ids.has(id)) === opening) return active
          const ids = new Set(active.tools?.ids)
          if (opening) ids.add(id)
          else ids.delete(id)
          const since = active.tools ? active.tools.since : time
          return { ...active, tools: ids.size ? { ids, since } : null }
        }
        case 'compaction/start':
          if (!data.compactionId || data.turn !== active.turn) return active
          // A cold window can contain an orphaned manual start with no turn
          // closer. Only a live start (or replay of that same ID) proves it.
          if (data.turn === null && !live && data.compactionId !== observedManual) return active
          return { ...active, compact: { id: data.compactionId, since: time } }
        case 'compaction/end':
          if (!active.compact || active.compact.id !== data.compactionId || active.turn !== data.turn) return active
          return { ...active, compact: null }
        default: return active
      }
    }

    /**
     * Reading source for one Session binding, derived from its event window.
     *
     * The window — not a running tally — is the source of truth. A reconnect
     * rebaseline (`replace`), a resumed scope and a late subscription all replay
     * it, so anything kept only as "I saw it happen" is lost exactly when it is
     * most wanted: the reading vanishes after a request, and the list empties.
     * Folding the window is idempotent, so those replays heal instead of erase.
     *
     * Appends only advance the current step or close a new row. Replacements,
     * older pages and settlements can rewrite earlier entries, so only those
     * changes need to replay the window. Keep at most the last ten closed rows.
     * @param binding - Session binding whose event window is folded.
     * @returns a bare observable usable as a slot `hooks` value.
     */
    function createReadingSource(binding) {
      const listeners = new Set()
      let snapshot = IDLE_READING
      // Client clock minus Host clock, learned only from live events: a replayed
      // event carries an old timestamp, so taking it as "now" is what once made
      // a taken-over request show less elapsed time than its own first chunk.
      let skew = 0
      /** The open or most recent step, bounded history and its summary. */
      let ledger
      let lastRevision
      let cancelFeed = null
      let cancelStatus = null
      let timer = null
      const page = typeof document === 'undefined' ? null : document

      function noteClock(entries) {
        for (const entry of entries) {
          const time = entry.event?.time
          if (typeof time === 'number' && time > 0) skew = Date.now() - time
        }
      }

      /** Append to a known prefix, or replay from scratch when no prefix is supplied. */
      function foldWindow(entries, prefix) {
        let completed = prefix?.completed ?? []
        let current = prefix?.current ?? null
        const routes = prefix?.routes ?? new Map()
        let active = prefix?.active ?? noActivity
        const observedManual = ledger?.active.turn === null ? ledger.active.compact?.id : undefined
        for (const entry of entries) {
          if (entry.event.type === 'session/end-seed' && entry.event.data.inherited) routes.clear()
          // A tool cannot have been dispatched before the step's message.
          if (entry.event.type !== 'tool/call' || current?.end != null) {
            active = activityAfter(active, entry.event, Boolean(prefix), observedManual)
          }
          const wasOpen = current !== null && current.end === null
          const next = fold(current, entry)
          if (wasOpen && next !== null && next.end !== null) {
            if (completed === prefix?.completed) completed = completed.slice()
            next.speed = measureSpeed(next, routes)
            completed.push(next)
            if (completed.length > HISTORY_LIMIT) completed.shift()
          } else if (next !== current && next?.end != null && completed.at(-1) === current) {
            // A trailing turn/end can refine an already closed row in place.
            if (completed === prefix?.completed) completed = completed.slice()
            completed[completed.length - 1] = next
          }
          current = next
        }
        return { completed, current, routes, active }
      }

      /** A replay creates fresh objects even when the visible measurements match. */
      function sameRows(left, right) {
        if (left === right) return true
        if (left.length !== right.length) return false
        for (let index = 0; index < left.length; index += 1) {
          const a = left[index], b = right[index]
          if (a.start !== b.start || a.first !== b.first || a.end !== b.end || a.tokens !== b.tokens ||
              a.retries !== b.retries || a.outcome !== b.outcome || a.errorKind !== b.errorKind ||
              a.provider !== b.provider || a.model !== b.model || a.speed.kind !== b.speed.kind ||
              a.speed.reason !== b.speed.reason) return false
        }
        return true
      }

      /**
       * The list and the summary, over the same ten requests.
       *
       * One sample, one window: the median covers exactly the rows the dialog
       * lists. Summarizing the whole loaded session instead let "median first
       * 3.8s" sit under a list that read 12–38s, because the fast requests were
       * all older than the ten on screen and could not be checked by eye. A
       * measured-window median also stops moving when earlier history loads,
       * since a full ten-row window no longer changes.
       *
       * Rows whose first chunk was never measured are skipped rather than
       * counted as zero: a failed request is a missing sample, not a fast one.
       */
      function ledgerOf(completed) {
        // Preserve reference identity for subscribers when the visible rows match.
        if (ledger !== undefined && sameRows(ledger.completed, completed)) {
          return { completed, history: ledger.history, stats: ledger.stats }
        }
        const history = []
        const firsts = []
        for (let index = completed.length - 1; index >= 0; index -= 1) {
          const row = completed[index]
          const first = row.first === null ? null : Math.max(0, row.first - row.start)
          if (first !== null) firsts.push(first)
          history.push({
            // Rounding the endpoints before subtraction can erase a short decode
            // window or inflate a one-shot response into a plausible TPS value.
            firstMs: first,
            totalMs: Math.max(0, row.end - row.start),
            tokens: row.tokens === undefined ? null : row.tokens,
            outcome: row.outcome,
            retries: row.retries,
            errorKind: row.errorKind,
            speed: row.speed,
            // The request's own end, on the client clock: the label then reads when
            // the request actually finished rather than when it was noticed.
            at: row.end + skew,
          })
        }
        const median = medianOf(firsts)
        return {
          completed,
          history,
          stats: history.length === 0
            ? null
            : {
              // The window the dialog lists, not how many of its rows were
              // measured: the tooltip names the requests, and the median may rest
              // on fewer readings when a row never produced a first chunk.
              count: history.length,
              medianMs: median,
            },
        }
      }

      /**
       * Re-derive everything from the window as it stands now.
       *
       * Deliberately does *not* teach the clock: a window replayed by `replace`
       * or `prepend` carries old timestamps, and reading them as "now" would
       * claim the Host clock is an hour behind and make a taken-over request
       * report less elapsed time than its own first chunk.
       */
      function refold(windowSnapshot) {
        const entries = windowSnapshot?.entries
        const { completed, current, routes, active } = foldWindow(Array.isArray(entries) ? entries : [])
        ledger = { ...ledgerOf(completed), current, routes, active }
      }

      function derive() {
        // Host time: every figure in the window is stamped by the Host clock.
        const now = Date.now() - skew
        const { current: row, active, stats, history } = ledger
        const status = binding.session?.getSnapshot?.()
        const connected = !status?.removed && status?.openState !== 'error' && status?.openState !== 'cold'
        const running = connected && status?.running !== false
        const stage = (phase, since) => ({
          visible: true, phase, firstMs: null, history, stats,
          totalMs: Number.isFinite(since) ? Math.max(0, now - since) : null,
        })
        if (active.compact && connected && (active.turn === null || running)) {
          return stage('compaction', active.compact.since)
        }
        if (running && row !== null && row.end === null) {
          const firstMs = row.first === null ? null : Math.max(0, row.first - row.start)
          // While retrying, the figure answers "how long has this retry been
          // waiting", so it counts from the failure rather than from the request.
          const base = row.retry === null ? row.start : row.retry.since
          const floor = row.retry === null && firstMs !== null ? firstMs : 0
          return {
            visible: true,
            phase: row.retry === null ? (firstMs === null ? 'waiting' : 'streaming') : 'retry',
            firstMs,
            totalMs: Math.max(floor, now - base),
            waitMs: row.retry ? Math.max(0, now - row.start) : undefined,
            history: ledger.history,
            stats: ledger.stats,
          }
        }
        if (running && active.tools) return stage('tools', active.tools.since)
        if (running && active.turn !== null && (active.turnAt !== null || status?.running)) {
          return stage('processing', active.turnAt)
        }
        if (row !== null && row.end !== null && now < row.hideAt) {
          const firstMs = row.first === null ? null : Math.max(0, row.first - row.start)
          return {
            visible: true,
            phase: 'done',
            firstMs,
            totalMs: Math.max(firstMs ?? 0, row.end - row.start),
            history: ledger.history,
            stats: ledger.stats,
          }
        }
        if (stats) return stage(stats.medianMs === null ? 'unmeasured' : 'summary', null)
        return { visible: false, phase: 'idle', firstMs: null, totalMs: null, history: ledger.history, stats: ledger.stats }
      }

      function refresh(emit) {
        const next = derive()
        if (!sameReading(snapshot, next)) {
          snapshot = next
          if (emit) for (const listener of [...listeners]) listener()
        }
        armTimers()
      }

      function clearTimers() {
        if (timer !== null) clearTimeout(timer)
        timer = null
      }

      function armTimers() {
        clearTimers()
        const { visible, phase, totalMs, firstMs, waitMs } = snapshot
        if (!listeners.size || !visible || page?.hidden || totalMs === null) return
        // Long durations round to whole seconds. Wake for the next rounding
        // boundary, plus any earlier colour change on the unrounded clock.
        let delay
        if (phase === 'done') delay = ledger.current.hideAt - (Date.now() - skew)
        else {
          delay = totalMs < SLOW_MS ? TICK_MS : (Math.floor((totalMs + 500) / 1000) + 1) * 1000 - 500 - totalMs
          if (firstMs === null && (phase === 'waiting' || phase === 'retry')) {
            const elapsed = waitMs ?? totalMs
            if (elapsed < SLOW_MS) delay = Math.min(delay, SLOW_MS - elapsed)
            else if (elapsed < LATE_MS) delay = Math.min(delay, LATE_MS - elapsed)
          }
        }
        timer = setTimeout(() => {
          timer = null
          refresh(true)
        }, Math.max(1, Math.min(delay, 2147483647)))
      }

      function onVisibility() {
        if (page.hidden) clearTimers()
        else refresh(true)
      }

      function watchStatus() {
        const session = binding.session
        if (!session?.subscribe || !session.getSnapshot) return null
        let { running, removed, openState } = session.getSnapshot()
        return session.subscribe(() => {
          const next = session.getSnapshot()
          if (running === next.running && removed === next.removed && openState === next.openState) return
          running = next.running
          removed = next.removed
          openState = next.openState
          refresh(true)
        })
      }

      function onFeed() {
        const windowSnapshot = binding.eventSource.getSnapshot()
        const change = windowSnapshot?.change
        // A missed notification means the last delta alone cannot reconstruct
        // the window. Replay the snapshot instead of losing a request boundary.
        const revision = windowSnapshot?.revision
        const gap = Number.isSafeInteger(revision) && Number.isSafeInteger(lastRevision) && revision !== lastRevision + 1
        lastRevision = revision
        if (ledger && !gap && change?.kind === 'append' && Array.isArray(change.entries)) {
          // Do not read windowSnapshot.entries here: DSH materializes it lazily.
          const { current, completed, routes, active } = foldWindow(change.entries, ledger)
          if (current === ledger.current && active === ledger.active) return
          noteClock(change.entries)
          ledger = { ...ledgerOf(completed), current, routes, active }
        } else {
          if (change?.kind === 'settle-assistant' && change.entry !== undefined) noteClock([change.entry])
          refold(windowSnapshot)
        }
        refresh(true)
      }

      /** Re-read the whole window without notifying (React reads right after). */
      function prime() {
        const windowSnapshot = binding.eventSource.getSnapshot()
        lastRevision = windowSnapshot?.revision
        refold(windowSnapshot)
        snapshot = derive()
        armTimers()
      }

      return {
        getSnapshot() {
          return snapshot
        },
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) {
            cancelFeed = binding.eventSource.subscribe(onFeed)
            prime()
            cancelStatus = watchStatus()
            page?.addEventListener?.('visibilitychange', onVisibility)
          }
          return () => {
            if (!listeners.delete(listener)) return
            if (listeners.size === 0) {
              if (cancelFeed !== null) {
                cancelFeed()
                cancelFeed = null
              }
              cancelStatus?.()
              cancelStatus = null
              page?.removeEventListener?.('visibilitychange', onVisibility)
              clearTimers()
              ledger = undefined
            }
          }
        },
      }
    }

    /** A source that never publishes, for a Session whose binding is unavailable. */
    const DEAD_SOURCE = {
      getSnapshot() { return IDLE_READING },
      subscribe() { return () => {} },
    }

    /** Stable selector: the reading object itself. */
    function readingOf(reading) {
      return reading
    }

    /**
     * Resolve (and cache) the reading source for one Session generation.
     *
     * The Host owns each binding. Share a source between readers of that exact
     * generation without pinning its Session, context or event window after close.
     */
    function readingSources(ctx) {
      const cache = new WeakMap()
      return function sourceFor(sessionId) {
        if (typeof ctx.sessions.binding !== 'function') return DEAD_SOURCE
        const binding = ctx.sessions.binding(sessionId)
        const events = binding?.eventSource
        if (typeof events?.getSnapshot !== 'function' || typeof events.subscribe !== 'function') return DEAD_SOURCE
        const cached = cache.get(binding)
        if (cached !== undefined) return cached
        const source = createReadingSource(binding)
        cache.set(binding, source)
        return source
      }
    }

    const twoDigits = part => String(part).padStart(2, '0')

    // Display only known classifications. Provider messages can contain account
    // details, URLs and secrets; neither visible copy nor accessibility text needs them.
    function failureLabel(kind, t) {
      switch (kind) {
        case 'timeout': return t('timeout')
        case 'rateLimit': return t('rateLimit')
        case 'network': return t('network')
        case 'auth': return t('auth')
        case 'unavailable': return t('unavailable')
        default: return t('unknownError')
      }
    }

    function speedReason(reason, t) {
      switch (reason) {
        case 'noUsage': return t('noUsage')
        case 'noFirst': return t('noFirst')
        case 'short': return t('short')
        case 'burst': return t('burst')
        case 'unusual': return t('unusual')
        case 'retry': return t('speedRetry')
        case 'incomplete': return t('speedIncomplete')
        default: return t('invalid')
      }
    }

    function sampleSummary(history, limit, t) {
      const count = Math.min(history.length, limit)
      let first = 0, valid = 0
      for (let i = 0; i < count; ++i) {
        if (Number.isFinite(history[i].firstMs)) first++
        if (history[i].speed?.kind === 'valid') valid++
      }
      return fill(t('samples'), { count, first, valid })
    }

    /** Keep the column short, but distinguish identical ages by local completion time. */
    function requestTime(item, now, t) {
      const { at, outcome, retries, errorKind } = item
      const date = new Date(at)
      if (!Number.isFinite(date.getTime())) return '—'
      const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(twoDigits).join('-')
      const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(':')
      const age = Math.max(0, now - at)
      const minutes = Math.max(1, Math.floor(age / 60000))
      const hours = Math.floor(minutes / 60)
      const days = Math.floor(hours / 24)
      let label
      // A bare clock just before midnight would look newer than today's rows.
      if (age < CLOCK_WINDOW_MS && date.toDateString() === now.toDateString()) label = clock
      else if (minutes < 60) label = fill(t('minutesAgo'), { count: minutes })
      else if (hours < 24) label = fill(t('hoursAgo'), { count: hours })
      else if (days < 30) label = fill(t('daysAgo'), { count: days })
      else label = day
      const status = outcome === 'failed' ? t('failed') : outcome === 'cancelled' ? t('cancelled')
        : outcome === 'interrupted' ? t('interrupted') : outcome === 'unknown' ? t('incomplete') : null
      const retry = Number.isSafeInteger(retries) && retries > 0 ? fill(t('retries'), { count: retries }) : null
      const error = outcome === 'failed' ? failureLabel(errorKind, t) : null
      const title = [`${day} ${clock}`, status, error, retry].filter(Boolean).join(' · ')
      return h('time', { dateTime: date.toISOString(), title, 'aria-label': `${label} · ${title}` },
        label,
        status ? h('span', { className: outcome === 'failed' ? 'request-meter__failure' : 'request-meter__status' }, status) : null,
        retry ? h('span', { className: 'request-meter__status' }, retry) : null)
    }

    /**
     * The selected-position reading: a pill skinned like the host's other
     * statistics pills, its state dot, and the portalled dialog of recent
     * requests.
     *
     * Colour policy: the dot always carries the latency band; a figure only
     * takes the band colour once it is slow. No phase gets its own hue.
     * @param props - the injected reading hook and the locale seat.
     * @returns the pill, its dialog, and a dock-only balancing spacer.
     */
    function RequestMeter({ useReading, t, position = 'composer', preferences }) {
      const reading = useReading(readingOf)
      const { visible, phase, firstMs, totalMs, stats, history } = reading
      const waiting = phase === 'waiting'
      const retrying = phase === 'retry'
      const streaming = phase === 'streaming'
      const summary = phase === 'summary'
      const unmeasured = phase === 'unmeasured'
      const stage = phase === 'tools' ? t('tools') : phase === 'compaction' ? t('compaction')
        : phase === 'processing' ? t('processing') : null

      const [open, setOpen] = React.useState(false)
      const [placement, setPlacement] = React.useState(null)
      // A refused position switch. Held here rather than in the switch, because
      // the sentence goes under the dialog's rule, where there is room for it.
      const [positionFailure, setPositionFailure] = React.useState(null)
      const [positionPending, setPositionPending] = React.useState(false)
      const [, refreshAge] = React.useState(0)
      // Always subscribed, because hooks cannot be conditional. Without a settings
      // provider the frozen NO_PREFERENCES snapshot reports "unavailable", which
      // is exactly what the switch should say when it has nothing to write to.
      const preferencesSource = preferences ?? NO_PREFERENCES
      const positionPreferencesSnapshot = React.useSyncExternalStore(
        preferencesSource.subscribe,
        preferencesSource.getSnapshot,
        preferencesSource.getSnapshot,
      )
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const pillRef = React.useRef(null)
      const focusOnOpen = React.useRef(false)
      const positionBusy = React.useRef(false)
      const panelId = React.useId()

      useDismissOnOutsidePointer(rootRef, panelRef, open && visible, setOpen)
      // Idle summaries have no request ticker. Refresh their relative labels only
      // while the history can actually be read, including after a hidden tab wakes.
      const showAges = open && visible && history.length > 0
      React.useEffect(() => {
        if (!showAges) return undefined
        let timer
        const tick = () => refreshAge(value => value + 1)
        const schedule = () => {
          clearInterval(timer)
          if (!document.hidden) timer = setInterval(tick, 60000)
        }
        const visibility = () => {
          if (!document.hidden) tick()
          schedule()
        }
        schedule()
        document.addEventListener('visibilitychange', visibility)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', visibility)
        }
      }, [showAges])
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (panelRef.current?.contains(document.activeElement)) pillRef.current?.focus({ preventScroll: true })
          setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [open])
      React.useEffect(() => {
        if (!visible && open) setOpen(false)
      }, [visible, open])
      React.useEffect(() => {
        // A reopened dialog is a fresh attempt, not a continuation of the last one.
        if (!open) setPositionFailure(null)
      }, [open])
      React.useEffect(() => {
        if (!open || !focusOnOpen.current) return
        focusOnOpen.current = false
        panelRef.current?.focus({ preventScroll: true })
      }, [open])
      React.useEffect(() => {
        if (!open || !visible) return undefined
        const update = () => {
          if (rootRef.current === null) return
          const next = panelPlacement()
          setPlacement(old => old && Object.keys(next).every(key => next[key] === old[key]) ? old : next)
        }
        update()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
        if (panelRef.current) observer?.observe(panelRef.current)
        window.addEventListener('resize', update)
        window.addEventListener('scroll', update, true)
        return () => {
          observer?.disconnect()
          window.removeEventListener('resize', update)
          window.removeEventListener('scroll', update, true)
        }
      }, [open, visible, position])

      const totalText = totalMs === null ? null : formatDuration(totalMs, t('unitSecond'), t('unitMinute'))
      const firstText = firstMs === null ? null : formatDuration(firstMs, t('unitSecond'), t('unitMinute'))
      const medianText = summary && stats !== null
        ? formatDuration(stats.medianMs, t('unitSecond'), t('unitMinute'))
        : null
      const dotMs = stage || unmeasured ? null : summary ? stats?.medianMs
        : waiting || retrying ? (firstMs ?? reading.waitMs ?? totalMs) : firstMs

      const segments = []
      const add = (text, color) => {
        if (text === null || text === undefined || text === '') return
        segments.push({ text, color })
      }
      const sep = () => { segments.push({ text: '·', sep: true }) }
      if (stage) {
        add(stage, COLOR_LABEL)
        if (totalText !== null) {
          if (phase === 'processing') sep()
          add(` ${phase === 'processing' ? fill(t('turnTime'), { time: totalText }) : totalText}`, COLOR_VALUE)
        }
      } else if (unmeasured) {
        add(t('unmeasured'), COLOR_LABEL)
      } else if (waiting) {
        add(`${t('waiting')} `, COLOR_LABEL)
        add(totalText, figureColor(totalMs))
      } else if (retrying) {
        add(`${t('retry')} `, COLOR_LABEL)
        add(totalText, COLOR_WARN)
      } else if (summary) {
        add(`${t('median')} `, COLOR_LABEL)
        add(medianText, COLOR_VALUE)
      } else if (firstText === null) {
        // No first chunk to report (failed or cancelled request): the total alone.
        if (totalText !== null) {
          add(`${t('total')} `, COLOR_LABEL)
          add(totalText, COLOR_VALUE)
        }
      } else {
        add(`${t('first')} `, COLOR_LABEL)
        add(firstText, figureColor(firstMs))
        sep()
        add(` ${t('total')} `, COLOR_LABEL)
        add(totalText, COLOR_VALUE)
      }
      // The accessible name is the same reading, flattened.
      const plain = segments
        .map(segment => (segment.sep ? ' · ' : segment.text))
        .join('')
        .replace(/\s+/g, ' ')
        .trim()

      const label = h('span', { className: 'request-meter__label' }, segments.map((segment, index) => (
        segment.sep
          ? h('span', { key: index, className: 'request-meter__sep', 'aria-hidden': true }, segment.text)
          : h('span', { key: index, style: { color: segment.color } }, segment.text)
      )))

      const dot = h('span', {
        key: 'dot',
        'aria-hidden': true,
        className: streaming || waiting || retrying
          ? 'request-meter__dot request-meter__dot--active'
          : 'request-meter__dot',
        style: {
          width: DOT_SIZE,
          height: DOT_SIZE,
          borderRadius: '50%',
          flexShrink: 0,
          background: levelColor(dotMs),
          transition: 'background 200ms ease',
        },
      })

      const pill = h('button', {
        ref: pillRef,
        type: 'button',
        className: 'request-meter__pill',
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? panelId : undefined,
        'aria-label': plain,
        tabIndex: visible ? 0 : -1,
        onMouseDown: (event) => { event.preventDefault() },
        onClick: (event) => { if (open) setOpen(false); else openPanel(event?.detail === 0) },
      }, dot, label)

      // Retain the same button across phase changes, including mid-click.
      const help = summary || unmeasured
        ? [medianText === null ? null : fill(t('hintSummary'), { count: stats.count, value: medianText }),
          history.length ? sampleSummary(history, HISTORY_LIMIT, t) : null].filter(Boolean).join(' · ')
        : undefined
      const body = h(Tooltip, { label: help, disabled: open || !help }, pill)

      const anchor = h('span', {
        key: 'anchor',
        ref: rootRef,
        className: position === 'header' ? 'request-meter__anchor request-meter__anchor--header' : 'request-meter__anchor',
        'data-request-meter': phase,
        'data-request-meter-position': position,
        'aria-hidden': visible ? undefined : true,
        style: {
          ...(position === 'composer' ? RESERVED_STYLE : {
            ...RESERVED_STYLE, width: 'min(15em, 32vw)', maxWidth: 'min(15em, 32vw)',
          }),
          display: 'inline-flex',
          alignItems: 'center',
          // Left-aligned inside the reserve: the reading starts at one fixed
          // point and grows to the right, into the slack the reserve keeps.
          justifyContent: 'flex-start',
          minWidth: 0,
          // Visually last in the dock row: the ContextMeter is rendered after
          // the slot, so flex order is what puts this reading at the far right.
          order: position === 'composer' ? 99 : undefined,
          boxSizing: 'border-box',
          opacity: visible ? 1 : 0,
          transition: 'opacity 240ms ease',
          pointerEvents: visible ? 'auto' : 'none',
        },
      }, body)

      // One row per request, four columns. The whole list is a single grid with
      // `display: contents` rows, so the columns line up across every row without
      // magic widths: the labels that used to sit inside each reading now appear
      // once, in the heading row, and each cell carries only a value — and, where
      // the value is not self-explaining, its unit. TPS is named in the heading,
      // so its cells stay bare numbers under it.
      const durationCell = (value) => (value === null || value === undefined
        ? '—'
        : formatDuration(value, LIST_SECOND, LIST_MINUTE))

      const rowNode = (key, timeText, firstValue, totalValue, speed, totalColor) => {
        // Never dropped silently: a request whose speed cannot be measured keeps
        // its cell and says so, and the heading's question mark explains the dash.
        const unavailable = speed?.kind === 'unavailable'
        const uncertain = speed?.kind === 'uncertain'
        const reason = unavailable || uncertain ? speedReason(speed.reason, t) : undefined
        const value = !speed ? '' : unavailable ? t('tpsUnknown') : `${uncertain ? '≈' : ''}${formatTps(speed.rate)}`
        // Five cells, one per column of the table grid — including the empty one
        // that opens the gap. Every row must feed the same five tracks, or the
        // heading's labels line up with their own widths instead of the values'.
        return h('div', { key, className: 'request-meter__row' }, [
          h('span', { key: 'time', className: 'request-meter__cell request-meter__time' }, timeText),
          h('span', { key: 'gap', className: 'request-meter__gap', 'aria-hidden': true }, ''),
          h('span', { key: 'first', className: 'request-meter__cell', style: { color: bandColor(firstValue) } }, durationCell(firstValue)),
          h('span', { key: 'total', className: 'request-meter__cell', style: totalColor === undefined ? undefined : { color: totalColor } }, durationCell(totalValue)),
          h('span', {
            key: 'speed',
            className: unavailable ? 'request-meter__cell request-meter__unmeasured' : 'request-meter__cell',
            title: reason,
            role: reason ? 'img' : undefined,
            'aria-label': reason ? `${t('tpsHead')} ${value} · ${reason}` : undefined,
          }, value),
        ])
      }

      const panelRows = []
      const liveRow = !summary && visible && (waiting || retrying || streaming)
      if (open && liveRow) {
        panelRows.push(waiting || retrying
          // The phase word takes the time column, so the elapsed figure keeps its
          // own column instead of being glued to the word.
          ? rowNode('live', waiting ? t('waiting') : t('retry'), null, totalMs, null,
            retrying ? COLOR_WARN : figureColor(totalMs))
          : rowNode('live', t('live'), firstMs, totalMs, null))
      }
      const now = open ? new Date(Date.now()) : null
      // The dialog promises ten rows, so it keeps exactly ten of them: the row
      // still in flight is one of the ten, not an eleventh stacked on top. A
      // request starting or ending then swaps which row is on top without
      // adding or removing a line, and the card no longer changes height while
      // it is being read. While a request runs the oldest completed row steps
      // aside; it is back the moment the live row becomes a completed one.
      const historyShown = liveRow ? HISTORY_LIMIT - 1 : HISTORY_LIMIT
      for (let index = 0; open && index < history.length && index < historyShown; index += 1) {
        const item = history[index]
        panelRows.push(rowNode(`row-${index}`, requestTime(item, now, t), item.firstMs, item.totalMs, item.speed ?? unavailable('invalid')))
      }

      const panelPlacement = () => {
        const rect = rootRef.current.getBoundingClientRect()
        const panelRect = panelRef.current?.getBoundingClientRect()
        const width = Math.min(panelRect?.width ?? 384, Math.max(0, window.innerWidth - 24))
        const height = panelRect?.height ?? PANEL_MIN_ABOVE
        const roomAbove = Math.max(0, rect.top - PANEL_GAP - 12)
        const roomBelow = Math.max(0, window.innerHeight - rect.bottom - PANEL_GAP - 12)
        const below = position === 'header'
          ? roomBelow >= Math.min(height, PANEL_MIN_ABOVE) || roomBelow >= roomAbove
          : rect.top < PANEL_MIN_ABOVE && roomBelow >= roomAbove
        return {
          right: Math.round(Math.max(12, Math.min(window.innerWidth - width - 12, window.innerWidth - rect.right))),
          top: below ? Math.round(Math.max(12, rect.bottom + PANEL_GAP)) : null,
          bottom: below ? null : Math.round(Math.max(12, window.innerHeight - rect.top + PANEL_GAP)),
          maxHeight: below ? roomBelow : roomAbove,
        }
      }
      const openPanel = (keyboard = false) => {
        if (rootRef.current === null) return
        focusOnOpen.current = keyboard
        setPlacement(panelPlacement())
        setOpen(true)
      }

      const CLOCK = h(ClockIcon, { key: 'icon' })

      // Standing legend for the one thing in the list that needs explaining: the
      // dash a request gets when its speed cannot be measured.
      const HINT = t('tpsHint')
      const hint = h(Tooltip, { label: HINT }, h('span', {
        key: 'hint',
        className: 'request-meter__hint',
        role: 'img',
        'aria-label': HINT,
        tabIndex: 0,
      }, h(QuestionIcon)))

      /**
       * The position switch in the dialog's header.
       *
       * A toggle rather than a menu because the setting has exactly two
       * mutually exclusive values. The select it replaces spent a labelled row at
       * the foot of the list — on an action nobody takes twice — and still needed
       * a decision before the press. This costs the header row nothing and takes
       * one press, because there is only one other place to go.
       */
      const nextPosition = position === 'composer' ? 'header' : 'composer'
      const positionReady = positionPreferencesSnapshot.status === 'ready'
        && positionPreferencesSnapshot.writable
        && POSITIONS.includes(positionPreferencesSnapshot.value?.position)
      const toggleLabel = positionPreferencesSnapshot.status === 'loading'
        ? t('settingsLoading')
        : !positionReady
          ? (positionPreferencesSnapshot.status === 'unavailable' ? t('settingsUnavailable') : t('settingsReadonly'))
          : nextPosition === 'header' ? t('moveToHeader') : t('moveToComposer')
      const switchPosition = async () => {
        if (positionBusy.current || !positionReady || preferences === undefined) return
        positionBusy.current = true
        setPositionPending(true)
        setPositionFailure(null)
        try {
          const ok = await preferences.save(nextPosition, positionPreferencesSnapshot.revision)
          // A success needs no words: the pill leaves for the other position and
          // that motion is the confirmation. Only a refusal has to be explained.
          if (!ok) setPositionFailure(t('saveRefused'))
        } catch (error) {
          setPositionFailure(fill(t('saveFailed'), { reason: error instanceof Error ? error.message : String(error) }))
        } finally {
          positionBusy.current = false
          setPositionPending(false)
        }
      }
      const positionToggle = preferences === undefined ? null : h(Tooltip, { key: 'position', label: toggleLabel }, h('button', {
        type: 'button',
        className: 'request-meter__toggle',
        onClick: () => { void switchPosition() },
        disabled: !positionReady || positionPending,
        'aria-label': toggleLabel,
        'data-request-meter-toggle': nextPosition,
      }, h(PositionIcon, { up: nextPosition === 'header' })))

      const heading = panelRows.length ? fill(t('panelTitle'), { count: panelRows.length }) : t('panelNoRows')
      const panel = open && visible && placement !== null
        ? ReactDOM.createPortal(h('div', {
          ref: panelRef,
          id: panelId,
          tabIndex: -1,
          className: 'request-meter__panel',
          role: 'dialog',
          'aria-label': heading,
          style: {
            right: `${placement.right}px`, top: placement.top === null ? undefined : `${placement.top}px`,
            bottom: placement.bottom === null ? undefined : `${placement.bottom}px`,
            maxHeight: placement.maxHeight === undefined ? undefined : `${placement.maxHeight}px`,
          },
        }, [
          h('div', { key: 'title', className: 'request-meter__title' }, [
            // The heading names the list only. The session median lives in the
            // pill and its tooltip, where the words that explain it live too.
            h('span', { key: 'label', className: 'request-meter__titleLabel' },
              [CLOCK, heading]),
            h('span', { key: 'actions', className: 'request-meter__titleActions' }, [
              // The position switch sits here, in a row the dialog already pays
              // for, so the list keeps the height a labelled control used to take.
              positionToggle,
              hint,
            ]),
          ]),
          h('div', { key: 'rule', className: 'request-meter__titleRule', 'aria-hidden': true }),
          stage ? h('div', { key: 'stage', className: 'request-meter__stage' }, plain) : null,
          history.length ? h('div', { key: 'samples', className: 'request-meter__samples' },
            sampleSummary(history, historyShown, t)) : null,
          // Only a refused save has anything to say. Nothing is reserved for it:
          // the row appears with the error and leaves with it.
          positionFailure === null ? null : h('div', {
            key: 'positionFailure',
            className: 'request-meter__panelAlert',
            role: 'alert',
          }, positionFailure),
          panelRows.length > 0
            ? h('div', { key: 'table', className: 'request-meter__table' }, [
              h('div', { key: 'head', className: 'request-meter__head' }, [
                // The time column's own heading stays empty, but it still has to
                // occupy its track for the labels to sit over the right columns.
                h('span', { key: 'h0', className: 'request-meter__time' }, ''),
                h('span', { key: 'h1', className: 'request-meter__gap', 'aria-hidden': true }, ''),
                h('span', { key: 'h2', className: 'request-meter__cell' }, t('first')),
                h('span', { key: 'h3', className: 'request-meter__cell' }, t('total')),
                h('span', { key: 'h4', className: 'request-meter__cell' }, t('tpsHead')),
              ]),
              panelRows,
            ])
            : h('div', { key: 'empty', className: 'request-meter__empty' }, t('panelEmpty')),
        ]), document.body)
        : null

      // The dock row is centred as a whole, so a width on one side pushes every
      // neighbouring pill by half of it. An exactly-equal spacer on the opposite
      // side cancels that: the three host pills stay on their original centre,
      // and the reading fills the right slot instead of widening the row.
      const spacer = position === 'composer' ? h('span', {
        key: 'spacer',
        'aria-hidden': true,
        style: { ...RESERVED_STYLE, display: 'block', height: '1px', order: -1, pointerEvents: 'none' },
      }) : null

      if (position === 'header' && !visible) return null
      return h(React.Fragment, null, spacer, anchor, panel)
    }

    /**
     * Styles the reading cannot express inline. The pill rules deliberately
     * mirror the host's `StatsPills.module.css`; the dialog rules mirror its
     * `stat-dialog.module.css`, including CSS anchor placement.
     */
    const STYLES = `
.request-meter__pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  box-sizing: border-box;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.request-meter__label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.request-meter__anchor .request-meter__pill,
.request-meter__anchor .request-meter__tipAnchor { min-width: 0; max-width: 100%; }
.request-meter__sep { color: var(--dsw-alias-separator-primary); margin: 0 6px; }
@media (hover: hover) {
  .request-meter__pill:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.request-meter__pill:active { background: var(--dsw-alias-interactive-bg-active); }
.request-meter__pill[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); }
.request-meter__pill:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.request-meter__dot--active { animation: request-meter-breathe 1.6s ease-in-out infinite; }
@keyframes request-meter-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
@media (prefers-reduced-motion: reduce) {
  .request-meter__dot--active { animation: none; }
}
/* The hover explanation. Portalled to the body, so it is positioned against the
   viewport and cannot be clipped by the dock's own overflow. */
.request-meter__tipAnchor { display: inline-flex; }
.request-meter__tip {
  position: fixed;
  box-sizing: border-box;
  z-index: 1200;
  transform: translate(-50%, -100%);
  max-width: min(280px, calc(100vw - 24px));
  padding: 5px 9px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-specific-menu);
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
  text-align: center;
  pointer-events: none;
}
.request-meter__panel {
  position: fixed;
  z-index: 1100;
  box-sizing: border-box;
  /* A settled width that still yields to its content. 24em is the shape the
     numbers were designed for: the figures hold still, the time keeps a readable
     gap, and a larger Settings font widens everything in step. But a row can need
     more — once a duration reaches minutes, a twelve-minute total is about 30px
     wider than a few seconds, on two columns at once, which measured out to 19px
     of overflow: the speed column clipped by the card edge. max-content lets the
     dialog grow to fit exactly that row and no further; the min keeps the
     everyday shape identical, and the max is where the extra width stops buying
     legibility. It stays right anchored, so it grows leftward and never moves
     the pill. */
  width: max-content;
  min-width: min(24em, calc(100vw - 24px));
  max-width: min(32em, calc(100vw - 24px));
  padding: 16px;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  cursor: default;
  max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px)));
  overflow-x: hidden;
  overflow-y: auto;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.request-meter__title {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.request-meter__titleLabel { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.request-meter__titleLabel svg { width: 14px; height: 14px; flex: none; }
.request-meter__hint {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: default;
}
.request-meter__hint svg { width: 14px; height: 14px; }
.request-meter__hint:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; border-radius: var(--dsw-radius-sm); }
.request-meter__unmeasured { color: var(--dsw-alias-label-tertiary); }
.request-meter__titleRule { margin-bottom: 10px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
.request-meter__stage { margin-bottom: 7px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.request-meter__samples { color: var(--dsw-alias-label-tertiary); margin-bottom: 7px; overflow-wrap: anywhere; }
.request-meter__time time { display: flex; justify-content: flex-end; align-items: baseline; flex-wrap: wrap; column-gap: 5px; white-space: nowrap; }
.request-meter__status { color: var(--dsw-alias-label-secondary); }
.request-meter__failure { color: var(--dsw-alias-state-error-primary); }
.request-meter__cell[title], .request-meter__time time { cursor: help; }
/* One grid, five tracks: the time, the flexible gap, then the three figures.
   Every cell of every row — and of the heading — is an item of this single grid,
   which is the only way the heading's labels can sit over the values' columns:
   per-row grids would each size their own tracks and align only at the edges. */
.request-meter__table {
  display: grid;
  grid-template-columns: minmax(min-content, max-content) minmax(0, 1fr) max-content max-content max-content;
  align-items: baseline;
  gap: 7px 12px;
  /* Status labels can wrap below the timestamp. Only very narrow viewports or
     unusually long durations need to scroll; never clip the speed column. */
  overflow-x: auto;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 380px) {
  .request-meter__panel { padding: 12px; }
  .request-meter__table { column-gap: 6px; }
}
/* Rows are grid passthroughs so their cells land on those shared tracks. */
.request-meter__head,
.request-meter__row { display: contents; }
.request-meter__cell { text-align: right; }
.request-meter__head .request-meter__cell { color: var(--dsw-alias-label-tertiary); }
.request-meter__time { color: var(--dsw-alias-label-tertiary); }
.request-meter__empty { color: var(--dsw-alias-label-tertiary); }
.request-meter__titleActions { display: inline-flex; align-items: center; gap: 2px; flex: none; }
/* The position switch. Sized to the 14px glyph it holds, so the header row keeps
   the height it had before the switch existed: the whole control costs the title
   line nothing, which is the point of moving it out of the list. */
.request-meter__toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.request-meter__toggle:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.request-meter__toggle:disabled { opacity: 0.5; cursor: not-allowed; }
.request-meter__toggle:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.request-meter__toggle svg { width: 14px; height: 14px; }
.request-meter__panelAlert { margin-bottom: 10px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.request-meter__settings {
  max-width: 560px;
  color: var(--dsw-alias-label-primary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 1.6;
}
.request-meter__settings h3 { font-size: inherit; font-weight: 600; margin: 0 0 16px; }
.request-meter__settings fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
.request-meter__settings legend { margin-bottom: 8px; }
.request-meter__settings fieldset label { display: flex; align-items: center; gap: 8px; margin: 6px 0; cursor: pointer; }
.request-meter__settings input { accent-color: var(--dsw-alias-brand-primary); }
.request-meter__settingsHint { color: var(--dsw-alias-label-tertiary); margin: 12px 0; }
.request-meter__settings button {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 5px 10px;
  background: var(--dsw-specific-menu);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.request-meter__settings button { cursor: pointer; }
.request-meter__settings button:disabled { opacity: 0.5; cursor: not-allowed; }
.request-meter__settings button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.request-meter__settingsStatus { color: var(--dsw-alias-label-tertiary); margin-top: 8px; overflow-wrap: anywhere; }
.request-meter__settingsStatus[role='alert'] { color: var(--dsw-alias-state-error-primary); }
`.trim()

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx, config = {}) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARY), 'request-meter: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.requestMeterStyles = ''
          style.textContent = STYLES
          document.head.append(style)
          return () => { style.remove() }
        }, 'request-meter: styles')
        const sourceFor = readingSources(ctx)
        const preferences = positionPreferences()
        ctx.inject(['configForms'], (child) => {
          if (typeof child.configForms.get !== 'function') return
          const form = child.configForms.get(CONFIG_ENTRY)
          if (typeof form?.getSnapshot !== 'function' || typeof form.subscribe !== 'function' || typeof form.mutate !== 'function') return
          child.effect(() => preferences.attach(form), 'request-meter: configuration form')
          child.slots.inject('plugins.bundle.config', () => child.slots.register({
            name: 'plugins.bundle.config', key: '@relaxcoder/dsh-request-meter', locale: NS,
            inject: () => ({ preferences }),
          }, React.memo(PositionSettings)))
        })
        ctx.effect(() => {
          let position
          let disposeSeat = () => {}
          const update = () => {
            const value = config.position?.getSnapshot()
            const next = POSITIONS.includes(value) ? value : 'composer'
            if (next === position) return
            // Remove the old declaration wait and contribution BEFORE registering another.
            disposeSeat()
            position = next
            const name = next === 'header' ? 'conversation.session.header.utilities' : 'conversation.composer.dock'
            disposeSeat = ctx.slots.inject(name, () => ctx.slots.register({
              name, id: 'request-meter', order: next === 'header' ? -20 : 2, locale: NS,
              inject: (sessionId) => ({ position: next, preferences, hooks: { reading: sourceFor(sessionId) } }),
            }, React.memo(RequestMeter)))
          }
          update()
          const off = config.position?.subscribe(update) ?? (() => {})
          return () => { off(); disposeSeat() }
        }, 'request-meter: selected position')
      },
    }
  },
})
