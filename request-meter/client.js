/**
 * Request meter — a standing, clickable reading in the composer dock.
 *
 * While a model request runs it reports that request's first-chunk latency and
 * total time; once the conversation settles it falls back to a session summary
 * (the median first-chunk latency). Clicking opens an in-memory list of the last
 * few requests. Nothing is written to disk or the session log; after a reload,
 * the history and summary are rebuilt from the loaded Session event window.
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
    /** Hover delay before a tooltip appears, matching the host's dock pills. */
    const TOOLTIP_DELAY_MS = 200
    /** How long a finished reading stays readable before the summary returns. */
    const HOLD_MS = 3000
    /** Repaint cadence while a request is in flight. */
    const TICK_MS = 200
    /** A first chunk at or beyond this reads amber. */
    const SLOW_MS = 10000
    /** A first chunk at or beyond this reads red. */
    const LATE_MS = 20000
    /** Remembered requests, newest first. */
    const HISTORY_LIMIT = 10
    /** Session reading sources kept alive for reuse; the rest are re-derived on demand. */
    const SOURCE_CACHE_LIMIT = 32
    /**
     * Above this the quotient is not a generation speed at all: the answer
     * reached the Client in one piece, so the decode window is a millisecond or
     * two and the reading explodes (268000 tps was measured in practice).
     * A real single stream decodes in the hundreds, so the ceiling sits far above
     * anything measured today and only turns away the impossible ones.
     */
    const MAX_TPS = 9999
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
        first: '首字',
        total: '总',
        median: '中位首字',
        hintSummary: '最近 {count} 次请求，中位首字 {value}',
        panelTitle: '最近 {count} 次请求',
        panelEmpty: '还没有完成的请求',
        live: '进行中',
        tpsHead: '速度',
        minutesAgo: '{count} 分钟前',
        hoursAgo: '{count} 小时前',
        unitSecond: '秒',
        unitMinute: '分',
        tps: '{value} tps',
        tpsUnknown: '— tps',
        tpsHint: '— tps：缺少用量或有效生成时段，速度不可测',
      },
      en: {
        waiting: 'waiting',
        retry: 'retrying',
        first: 'first',
        total: 'total',
        median: 'median first',
        hintSummary: 'Last {count} requests, median first chunk {value}',
        panelTitle: 'Last {count} requests',
        panelEmpty: 'No completed requests yet',
        live: 'running',
        tpsHead: 'speed',
        minutesAgo: '{count}m ago',
        hoursAgo: '{count}h ago',
        unitSecond: 's',
        unitMinute: 'm',
        tps: '{value} tps',
        tpsUnknown: '— tps',
        tpsHint: '— tps: missing usage or a usable generation window; speed unavailable',
      },
    }

    /** Fill `{name}` placeholders in one message. */
    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole))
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
            top: Math.round(rect.top - 6),
          })
        }, TOOLTIP_DELAY_MS)
      }
      React.useEffect(() => cancel, [])
      // Opening the dialog supersedes the explanation it was about to give.
      React.useEffect(() => {
        if (disabled) hide()
      }, [disabled])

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
          role: 'tooltip',
          className: 'request-meter__tip',
          style: { left: `${at.left}px`, top: `${at.top}px` },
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

    /**
     * First-token time inside one durable compact Assistant stream.
     * Fallback for a request whose live frames the Client never observed.
     */
    function streamFirstTokenTime(records) {
      if (!Array.isArray(records)) return undefined
      for (const record of records) {
        if (record.type === 'chunk') {
          if (isTokenDelta(record.chunk)) return record.time
          continue
        }
        if (record.type === 'tool-call-chunks' && record.name !== undefined) return record.time0
        const fragments = record.type === 'tool-call-chunks' ? record.args : record.texts
        if (!Array.isArray(fragments)) continue
        let time = record.time0
        for (let index = 0; index < fragments.length; index += 1) {
          if (index > 0) time += record.dt[index - 1]
          if (fragments[index] !== '') return time
        }
      }
      return undefined
    }

    /** Round one duration to the tenth of a second the reading displays. */
    function roundTenth(value) {
      return value === null || value === undefined ? null : Math.round(value / 100) * 100
    }

    /** Output tokens one usage report carries, or null when it carries none. */
    function outputTokensOf(usage) {
      if (usage === null || typeof usage !== 'object') return null
      const value = usage.outputTokens
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
    }

    /**
     * Output speed over this request's own decode window — the span between the
     * first output token and the end of the message, the same denominator the
     * Host's statistics use.
     *
     * Null means "not measurable", never "zero": without a token count, without
     * a window, or above {@link MAX_TPS} there is no honest number to show.
     */
    function tokensPerSecond(firstMs, totalMs, tokens) {
      if (tokens === null || tokens === undefined || tokens <= 0) return null
      if (firstMs === null || firstMs === undefined || totalMs === null || totalMs === undefined) return null
      const decode = totalMs - firstMs
      if (decode <= 0) return null
      const rate = tokens / (decode / 1000)
      if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_TPS) return null
      return rate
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
     * registers. The list's figures sit in a column beside `tps`, so they use the
     * short English forms (`8.2s`, `1m30s`) whatever the UI language; the pill's
     * figures are glued to Chinese labels (`首字`, `总`) and keep `秒`/`分`.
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

    /** The list reads in the table's own register: English units, like `tps`. */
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
        && left.stats === right.stats
        && left.history === right.history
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
        case 'step/start':
          return {
            turn: event.data.turn,
            step: event.data.step,
            start: event.time,
            first: null,
            end: null,
            hideAt: 0,
            retry: null,
            tokens: null,
          }
        case 'assistant/attempt': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          const exact = streamFirstTokenTime(event.data.stream)
          if (row.first !== null || exact === undefined) return row
          // A failed attempt's live frames retire at settlement. Keep its first
          // output from the durable stream, like the Host's statistics fold, but
          // neither close the step nor end an ongoing retry with replayed output.
          return { ...row, first: exact }
        }
        case 'assistant/message': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          const exact = streamFirstTokenTime(event.data.stream)
          const tokens = outputTokensOf(event.data.usage)
          return {
            ...row,
            first: row.first === null ? (exact === undefined ? null : exact) : row.first,
            end: event.time,
            // Host time, not `Date.now()`: the window is folded again after every
            // durable event, and a folding that reads the clock would re-light a
            // request that finished minutes ago.
            hideAt: event.time + HOLD_MS,
            retry: null,
            tokens: tokens === null ? row.tokens : tokens,
          }
        }
        case 'llm/retry': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          // A chain of attempts is one wait, so the clock starts at the first
          // failure and keeps running through every later one.
          if (row.retry !== null) return row
          return { ...row, retry: { since: event.time } }
        }
        case 'llm/retry-started':
          // The retry *beginning* is not the retry *ending*. Clearing here is what
          // made the state last only the backoff (median 0.5s) while the retried
          // request was still in flight for up to a minute; it now clears when the
          // retried attempt produces a token.
          return row
        case 'step/end': {
          if (row === null || row.end !== null) return row
          if (event.data.turn !== row.turn || event.data.step !== row.step) return row
          return { ...row, end: event.time, hideAt: event.time + HOLD_MS, retry: null }
        }
        case 'turn/end': {
          if (row === null || row.end !== null) return row
          return { ...row, end: event.time, hideAt: event.time + HOLD_MS, retry: null }
        }
        default:
          return row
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
     * Cost is why the folding is split: durable events arrive a handful of times
     * per step, so refolding the whole window (a few thousand entries at most) is
     * affordable; live chunks arrive per token, and a refold per token would not
     * be. A transient batch therefore patches the open row alone — which is
     * exactly the one entry a full fold would have changed anyway.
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
      /** Everything the window says, recomputed whenever a durable entry moves. */
      let ledger
      let cancelFeed = null
      let ticker = null
      let hideTimer = null

      function noteClock(entries) {
        for (const entry of entries) {
          const time = entry.event?.time
          if (typeof time === 'number' && time > 0) skew = Date.now() - time
        }
      }

      /** Fold the whole window into its completed rows plus the open one. */
      function foldWindow(entries) {
        const completed = []
        let current = null
        for (const entry of entries) {
          const wasOpen = current !== null && current.end === null
          const next = fold(current, entry)
          if (wasOpen && next !== null && next.end !== null) completed.push(next)
          current = next
        }
        return { completed, current }
      }

      /** Whether two folds produced the same completed rows, object for object. */
      function sameRows(left, right) {
        if (left.length !== right.length) return false
        for (let index = 0; index < left.length; index += 1) {
          if (left[index] !== right[index]) return false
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
        // A fold rebuilds every row, but only the ones it actually changed are new
        // objects. Reusing the list then keeps the reading referentially equal, so
        // an unchanged history does not repaint the pill.
        if (ledger !== undefined && sameRows(ledger.completed, completed)) {
          return { completed, history: ledger.history, stats: ledger.stats }
        }
        const history = []
        const firsts = []
        for (let index = completed.length - 1; index >= 0 && history.length < HISTORY_LIMIT; index -= 1) {
          const row = completed[index]
          const first = row.first === null ? null : Math.max(0, row.first - row.start)
          if (first !== null) firsts.push(first)
          history.push({
            firstMs: roundTenth(first),
            totalMs: roundTenth(Math.max(0, row.end - row.start)),
            tokens: row.tokens === undefined ? null : row.tokens,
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
              medianMs: median === null ? null : roundTenth(median),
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
      function refold() {
        const entries = binding.eventSource.getSnapshot().entries
        const { completed, current } = foldWindow(entries)
        ledger = { ...ledgerOf(completed), current }
      }

      function derive() {
        // Host time: every figure in the window is stamped by the Host clock.
        const now = Date.now() - skew
        const row = ledger === undefined ? null : ledger.current
        if (row !== null && row.end === null) {
          const firstMs = row.first === null ? null : Math.max(0, row.first - row.start)
          // While retrying, the figure answers "how long has this retry been
          // waiting", so it counts from the failure rather than from the request.
          const base = row.retry === null ? row.start : row.retry.since
          const floor = row.retry === null && firstMs !== null ? firstMs : 0
          return {
            visible: true,
            phase: row.retry === null ? (firstMs === null ? 'waiting' : 'streaming') : 'retry',
            firstMs: roundTenth(firstMs),
            totalMs: roundTenth(Math.max(floor, Math.max(0, now - base))),
            history: ledger.history,
            stats: ledger.stats,
          }
        }
        if (row !== null && now < row.hideAt) {
          const firstMs = row.first === null ? null : Math.max(0, row.first - row.start)
          return {
            visible: true,
            phase: 'done',
            firstMs: roundTenth(firstMs),
            totalMs: roundTenth(Math.max(firstMs === null ? 0 : firstMs, Math.max(0, row.end - row.start))),
            history: ledger.history,
            stats: ledger.stats,
          }
        }
        if (ledger.stats !== null && ledger.stats.medianMs !== null) {
          return { visible: true, phase: 'summary', firstMs: null, totalMs: null, history: ledger.history, stats: ledger.stats }
        }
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
        if (ticker !== null) {
          clearInterval(ticker)
          ticker = null
        }
        if (hideTimer !== null) {
          clearTimeout(hideTimer)
          hideTimer = null
        }
      }

      function armTimers() {
        if (listeners.size === 0) {
          clearTimers()
          return
        }
        const phase = snapshot.phase
        if (snapshot.visible && (phase === 'waiting' || phase === 'retry' || phase === 'streaming')) {
          if (hideTimer !== null) {
            clearTimeout(hideTimer)
            hideTimer = null
          }
          if (ticker === null) ticker = setInterval(() => { refresh(true) }, TICK_MS)
          return
        }
        if (ticker !== null) {
          clearInterval(ticker)
          ticker = null
        }
        if (phase === 'done' && hideTimer === null) {
          const row = ledger === undefined ? null : ledger.current
          const wait = row === null ? HOLD_MS : Math.max(0, row.hideAt - (Date.now() - skew)) + 20
          hideTimer = setTimeout(() => {
            hideTimer = null
            refresh(true)
          }, wait)
        }
      }

      /**
       * A pure-transient batch: live chunks only. They arrive per token, so the
       * open row is patched in place and the window is left alone.
       */
      function isTransientBatch(entries) {
        return entries.every(entry => entry.type === 'transient')
      }

      function onFeed() {
        const change = binding.eventSource.getSnapshot().change
        if (change.kind === 'append' && isTransientBatch(change.entries)) {
          noteClock(change.entries)
          let current = ledger.current
          for (const entry of change.entries) current = fold(current, entry)
          ledger = { ...ledger, current }
        } else {
          // A durable entry, a rebaseline, an older page or a settlement: every one
          // of them can move more than the open row, so the window decides.
          if (change.kind === 'append') noteClock(change.entries)
          else if (change.kind === 'settle-assistant' && change.entry !== undefined) noteClock([change.entry])
          refold()
        }
        refresh(true)
      }

      /** Re-read the whole window without notifying (React reads right after). */
      function prime() {
        refold()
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
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0) {
              if (cancelFeed !== null) {
                cancelFeed()
                cancelFeed = null
              }
              clearTimers()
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
     * A source subscribes to its Session only while something reads it, so the
     * cache is a convenience rather than an owner: it keeps the snapshot alive
     * across re-renders and drops the least recently read Session beyond the cap,
     * so a long run over many Sessions cannot grow it without bound.
     */
    function readingSources(ctx) {
      const cache = new Map()
      return function sourceFor(sessionId) {
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) return DEAD_SOURCE
        const cached = cache.get(sessionId)
        if (cached !== undefined && cached.binding === binding) {
          // Re-insert to mark it as most recently used.
          cache.delete(sessionId)
          cache.set(sessionId, cached)
          return cached.source
        }
        const source = createReadingSource(binding)
        cache.delete(sessionId)
        cache.set(sessionId, { binding, source })
        while (cache.size > SOURCE_CACHE_LIMIT) cache.delete(cache.keys().next().value)
        return source
      }
    }

    /** Wall-clock reading to the second, e.g. 18:37:12. */
    function clockTime(at) {
      const date = new Date(at)
      return [date.getHours(), date.getMinutes(), date.getSeconds()]
        .map(part => String(part).padStart(2, '0'))
        .join(':')
    }

    /** Whether two timestamps fall on the same local calendar day. */
    function sameDay(left, right) {
      const a = new Date(left)
      const b = new Date(right)
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
    }

    /**
     * Label of one remembered request: its wall clock while it is still part of
     * "now", its age once it is old — or once it belongs to an earlier day, where
     * a bare clock reading would read as unsorted.
     */
    function timeLabel(at, now, t) {
      const age = Math.max(0, now - at)
      if (age < CLOCK_WINDOW_MS && sameDay(at, now)) return clockTime(at)
      const minutes = Math.max(1, Math.floor(age / 60000))
      if (minutes < 60) return fill(t('minutesAgo'), { count: minutes })
      return fill(t('hoursAgo'), { count: Math.floor(minutes / 60) })
    }

    /**
     * The composer-dock reading: a pill skinned exactly like the host's other
     * statistics pills, its state dot, and the portalled dialog of recent
     * requests.
     *
     * Colour policy: the dot always carries the latency band; a figure only
     * takes the band colour once it is slow. No phase gets its own hue.
     * @param props - the injected reading hook and the locale seat.
     * @returns the pill and its balancing spacer.
     */
    function RequestMeter({ useReading, t }) {
      const reading = useReading(readingOf)
      const { visible, phase, firstMs, totalMs, stats, history } = reading
      const waiting = phase === 'waiting'
      const retrying = phase === 'retry'
      const streaming = phase === 'streaming'
      const summary = phase === 'summary'

      const [open, setOpen] = React.useState(false)
      const [placement, setPlacement] = React.useState(null)
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)

      useDismissOnOutsidePointer(rootRef, panelRef, open && visible, setOpen)
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [open])
      React.useEffect(() => {
        if (!visible && open) setOpen(false)
      }, [visible, open])

      const totalText = totalMs === null ? null : formatDuration(totalMs, t('unitSecond'), t('unitMinute'))
      const firstText = firstMs === null ? null : formatDuration(firstMs, t('unitSecond'), t('unitMinute'))
      const medianText = summary && stats !== null
        ? formatDuration(stats.medianMs, t('unitSecond'), t('unitMinute'))
        : null
      const dotMs = summary ? (stats === null ? null : stats.medianMs) : waiting || retrying ? totalMs : firstMs

      const segments = []
      const add = (text, color) => {
        if (text === null || text === undefined || text === '') return
        segments.push({ text, color })
      }
      const sep = () => { segments.push({ text: '·', sep: true }) }
      if (waiting) {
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
          background: retrying ? COLOR_WARN : levelColor(dotMs),
          transition: 'background 200ms ease',
        },
      })

      const pill = h('button', {
        type: 'button',
        className: 'request-meter__pill',
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-label': plain,
        tabIndex: visible ? 0 : -1,
        onMouseDown: (event) => { event.preventDefault() },
        onClick: () => { if (open) setOpen(false); else openPanel() },
      }, dot, label)

      // Only the idle summary explains itself on hover; during a request the pill
      // already says everything, and a tooltip would chase the ticking numbers.
      const body = summary && medianText !== null
        ? h(Tooltip, {
          label: fill(t('hintSummary'), { count: stats.count, value: medianText }),
          disabled: open,
        }, pill)
        : pill

      const anchor = h('span', {
        key: 'anchor',
        ref: rootRef,
        'data-request-meter': phase,
        'aria-hidden': visible ? undefined : true,
        style: {
          ...RESERVED_STYLE,
          display: 'inline-flex',
          alignItems: 'center',
          // Left-aligned inside the reserve: the reading starts at one fixed
          // point and grows to the right, into the slack the reserve keeps.
          justifyContent: 'flex-start',
          minWidth: 0,
          // Visually last in the dock row: the ContextMeter is rendered after
          // the slot, so flex order is what puts this reading at the far right.
          order: 99,
          boxSizing: 'border-box',
          opacity: visible ? 1 : 0,
          transition: 'opacity 240ms ease',
          pointerEvents: visible ? 'auto' : 'none',
        },
      }, body)

      // One row per request, four columns. The whole list is a single grid with
      // `display: contents` rows, so the columns line up across every row without
      // magic widths: the labels that used to sit inside each reading now appear
      // once, in the heading row, and each cell carries only a value and its unit.
      const durationCell = (value) => (value === null || value === undefined
        ? '—'
        : formatDuration(value, LIST_SECOND, LIST_MINUTE))

      const rowNode = (key, timeText, firstValue, totalValue, tokens, measured, totalColor) => {
        // Never dropped silently: a request whose speed cannot be measured keeps
        // its cell and says so, and the heading's question mark explains the dash.
        const rate = measured ? tokensPerSecond(firstValue, totalValue, tokens) : null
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
            className: measured && rate === null ? 'request-meter__cell request-meter__unmeasured' : 'request-meter__cell',
          }, measured ? (rate === null ? t('tpsUnknown') : fill(t('tps'), { value: formatTps(rate) })) : ''),
        ])
      }

      const panelRows = []
      if (!summary && visible && (waiting || retrying || streaming)) {
        panelRows.push(waiting || retrying
          // The phase word takes the time column, so the elapsed figure keeps its
          // own column instead of being glued to the word.
          ? rowNode('live', waiting ? t('waiting') : t('retry'), null, totalMs, null, false,
            retrying ? COLOR_WARN : figureColor(totalMs))
          : rowNode('live', t('live'), firstMs, totalMs, null, false))
      }
      const now = Date.now()
      for (let index = 0; index < history.length; index += 1) {
        const item = history[index]
        panelRows.push(rowNode(`row-${index}`, timeLabel(item.at, now, t), item.firstMs, item.totalMs, item.tokens, true))
      }

      const openPanel = () => {
        const rect = rootRef.current === null ? null : rootRef.current.getBoundingClientRect()
        if (rect === null) return
        const above = rect.top >= PANEL_MIN_ABOVE
        setPlacement({
          right: Math.max(12, Math.round(window.innerWidth - rect.right)),
          top: above ? null : Math.round(rect.bottom + PANEL_GAP),
          bottom: above ? Math.round(window.innerHeight - rect.top + PANEL_GAP) : null,
        })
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

      const panel = open && visible && placement !== null
        ? ReactDOM.createPortal(h('div', {
          ref: panelRef,
          className: 'request-meter__panel',
          role: 'dialog',
          'aria-label': fill(t('panelTitle'), { count: history.length }),
          style: { right: `${placement.right}px`, top: placement.top === null ? undefined : `${placement.top}px`, bottom: placement.bottom === null ? undefined : `${placement.bottom}px` },
        }, [
          h('div', { key: 'title', className: 'request-meter__title' }, [
            // The heading names the list only. The session median lives in the
            // pill and its tooltip, where the words that explain it live too.
            h('span', { key: 'label', className: 'request-meter__titleLabel' },
              [CLOCK, fill(t('panelTitle'), { count: history.length })]),
            hint,
          ]),
          h('div', { key: 'rule', className: 'request-meter__titleRule', 'aria-hidden': true }),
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
      const spacer = h('span', {
        key: 'spacer',
        'aria-hidden': true,
        style: { ...RESERVED_STYLE, display: 'block', height: '1px', order: -1, pointerEvents: 'none' },
      })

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
.request-meter__label { min-width: 0; overflow: visible; }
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
/* One grid, five tracks: the time, the flexible gap, then the three figures.
   Every cell of every row — and of the heading — is an item of this single grid,
   which is the only way the heading's labels can sit over the values' columns:
   per-row grids would each size their own tracks and align only at the edges. */
.request-meter__table {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) max-content max-content max-content;
  align-items: baseline;
  gap: 7px 12px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
/* Rows are grid passthroughs so their cells land on those shared tracks. */
.request-meter__head,
.request-meter__row { display: contents; }
.request-meter__cell { text-align: right; }
.request-meter__head .request-meter__cell { color: var(--dsw-alias-label-tertiary); }
.request-meter__time { color: var(--dsw-alias-label-tertiary); }
.request-meter__empty { color: var(--dsw-alias-label-tertiary); }
`.trim()

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARY), 'request-meter: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.requestMeterStyles = ''
          style.textContent = STYLES
          document.head.append(style)
          return () => { style.remove() }
        }, 'request-meter: styles')
        const sourceFor = readingSources(ctx)
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'request-meter',
          order: 2,
          locale: NS,
          inject: (sessionId) => ({ hooks: { reading: sourceFor(sessionId) } }),
        }, React.memo(RequestMeter)))
      },
    }
  },
})