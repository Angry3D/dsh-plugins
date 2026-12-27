import { createRequire } from 'node:module'
import { realpathSync, readFileSync, statSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'trellis-workflow-state'

export const ROLES = Object.freeze(['implement', 'check', 'research'])
export const DEFAULT_SKIP_KEYWORD = 'no-trellis'
export const GENERIC_BODY = 'Refer to workflow.md for current step.'
export const ROLE_MARKER = /^[ \t]*trellis-role:[ \t]*([a-z]+)[ \t]*$/i
const TASK_MARKER = /^[ \t]*trellis-task:[ \t]*(.+)[ \t]*$/i

const MARKER_OPEN = '<workflow-state>'
const MARKER_CLOSE = '</workflow-state>'
const ROLE_SET = new Set(ROLES)
const MAX_FILE_BYTES = Object.freeze({
  config: 64 * 1024,
  workflow: 512 * 1024,
  pointer: 32 * 1024,
  task: 64 * 1024,
  manifest: 256 * 1024,
  role: 64 * 1024,
})

/** Await an existence probe that never throws. */
async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** Read a bounded UTF-8 file, returning undefined for any failure. */
export async function readText(path, maxBytes = MAX_FILE_BYTES.workflow) {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > maxBytes) return undefined
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Walk up from cwd to the nearest directory containing `.trellis/workflow.md`. */
export async function findTrellisRoot(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return undefined
  let current = await canonicalPath(cwd)
  if (current === undefined) return undefined
  try { if (!(await stat(current)).isDirectory()) return undefined } catch { return undefined }
  while (true) {
    if (await exists(join(current, '.trellis', 'workflow.md'))) return current
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** The entry skill is written only by `trellis init --dsh`. */
export async function isDshInitialised(root) {
  try {
    return (await stat(join(root, '.dsh', 'skills', 'trellis-start', 'SKILL.md'))).isFile() &&
      (await stat(join(root, '.trellis', 'workflow.md'))).isFile()
  } catch {
    return false
  }
}

/** Extract workflow breadcrumb bodies; workflow.md remains the sole text source. */
export function parseBreadcrumbs(markdown) {
  const result = new Map()
  const pattern = /^\[workflow-state:([a-z0-9_-]+)\]\s*\r?\n([\s\S]*?)^\[\/workflow-state:\1\]\s*$/gim
  let match
  while ((match = pattern.exec(markdown)) !== null) {
    const body = (match[2] ?? '').trim()
    if (body !== '') result.set(match[1].toLowerCase(), body)
  }
  return result
}

/** Read skip_keyword from YAML using the installed DSH YAML parser. */
export function resolveSkipKeyword(configText, yamlLoad = () => undefined) {
  if (configText === undefined) return DEFAULT_SKIP_KEYWORD
  try {
    const parsed = yamlLoad(configText)
    const value = parsed?.prompt_injection?.skip_keyword
    return typeof value === 'string' ? value : DEFAULT_SKIP_KEYWORD
  } catch {
    return DEFAULT_SKIP_KEYWORD
  }
}

/** Check a case-insensitive, standalone skip keyword. */
export function promptSkips(prompt, keyword) {
  const trimmed = typeof keyword === 'string' ? keyword.trim() : ''
  if (trimmed === '') return false
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'i').test(prompt)
}

/** Resolve the active task pointer for a DSH session. */
export async function resolveActiveTask(root, sessionId) {
  if (!validSessionId(sessionId)) return undefined
  const raw = await readText(
    join(root, '.trellis', '.runtime', 'sessions', `dsh_${sessionId}.json`),
    MAX_FILE_BYTES.pointer,
  )
  return parsePointer(raw)
}

function validSessionId(id) {
  return typeof id === 'string' && id !== '' && !/[\\/\0]/.test(id)
}

function parsePointer(raw) {
  if (raw === undefined) return undefined
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const ref = parsed.current_task
    return typeof ref === 'string' && ref.trim() !== '' ? ref : undefined
  } catch {
    return undefined
  }
}

/** Resolve a relative or absolute task reference. */
export function resolveTaskPath(root, taskRef) {
  if (typeof taskRef !== 'string' || taskRef.trim() === '') return undefined
  return isAbsolute(taskRef) ? resolve(taskRef) : resolve(root, taskRef)
}

/** Whether candidate is the project root or one of its descendants. */
export function isPathWithin(root, candidate) {
  const relativePath = relative(resolve(root), resolve(candidate))
  return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
}

/** Resolve existing paths without accepting missing or inaccessible targets. */
async function canonicalPath(path) {
  try { return await realpath(path) } catch { return undefined }
}

/** Resolve a task only under the project's real .trellis/tasks directory. */
export async function resolveContainedTask(root, taskRef) {
  const candidate = resolveTaskPath(root, taskRef)
  if (candidate === undefined) return undefined
  // Compare canonical paths on both sides: the tasks directory may itself be
  // an alias to another directory inside the project, and dispatched bindings
  // carry the canonical task path rather than the alias used by the pointer.
  const [project, tasks, task] = await Promise.all([
    canonicalPath(root), canonicalPath(join(root, '.trellis', 'tasks')), canonicalPath(candidate),
  ])
  if (project === undefined || tasks === undefined || task === undefined) return undefined
  if (!isPathWithin(project, tasks) || !isPathWithin(tasks, task)) return undefined
  try { if (!(await stat(task)).isDirectory()) return undefined } catch { return undefined }
  return task
}

/** Read a task-owned file only when its real path remains inside that task. */
async function taskFile(taskPath, filename) {
  const file = await canonicalPath(join(taskPath, filename))
  return file !== undefined && isPathWithin(taskPath, file) ? file : undefined
}

/** Read the status and id from task.json; undefined means the record is unusable. */
export async function readTaskRecord(taskPath) {
  if (typeof taskPath !== 'string') return undefined
  const file = await taskFile(taskPath, 'task.json')
  if (file === undefined) return undefined
  const raw = await readText(file, MAX_FILE_BYTES.task)
  return parseTaskRecord(raw, taskPath)
}

function parseTaskRecord(raw, taskPath) {
  if (raw === undefined) return undefined
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    if (typeof parsed.status !== 'string' || parsed.status === '') return undefined
    const id = typeof parsed.id === 'string' && parsed.id !== ''
      ? parsed.id
      : basename(taskPath) || taskPath
    return { id, status: parsed.status }
  } catch {
    return undefined
  }
}

/** Render the stable Trellis workflow-state envelope. */
export function renderBreadcrumb(taskId, status, body) {
  const header = taskId === undefined ? `Status: ${status}` : `Task: ${taskId} (${status})`
  return `${MARKER_OPEN}\n${header}\n${body}\n${MARKER_CLOSE}`
}

/** The budget includes the ellipsis and closing tag. Omit an envelope too small to be valid. */
export function truncate(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0 || text.length <= maxChars) return text
  const wrapped = text.startsWith(`${MARKER_OPEN}\n`) && text.endsWith(`\n${MARKER_CLOSE}`)
  const suffix = wrapped ? `…\n${MARKER_CLOSE}` : '…'
  const available = Math.floor(maxChars) - suffix.length
  if (available < (wrapped ? MARKER_OPEN.length + 1 : 0)) return ''
  const prefix = text.slice(0, available).replace(/[\uD800-\uDBFF]$/, '')
  return prefix + suffix
}

/** Flatten selected text blocks from the step's offered messages. */
export function messageText(messages, predicate = () => true) {
  const parts = []
  for (const message of messages ?? []) {
    if (!predicate(message)) continue
    for (const block of message.content ?? []) {
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n')
}

/** Compose one turn's state from the project's canonical files. */
export async function workflowStateFor({ root, sessionId, prompt, maxChars, yamlLoad }) {
  const configText = await readText(join(root, '.trellis', 'config.yaml'), MAX_FILE_BYTES.config)
  const skipKeyword = resolveSkipKeyword(configText, yamlLoad)
  if (promptSkips(prompt, skipKeyword)) return undefined

  const workflows = await readText(join(root, '.trellis', 'workflow.md'), MAX_FILE_BYTES.workflow)
  if (workflows === undefined) {
    return truncate(renderBreadcrumb(undefined, 'task_error', GENERIC_BODY), maxChars)
  }
  const bodies = parseBreadcrumbs(workflows)
  const taskRef = await resolveActiveTask(root, sessionId)
  if (taskRef === undefined) {
    return truncate(renderBreadcrumb(undefined, 'no_task', bodies.get('no_task') || GENERIC_BODY), maxChars)
  }

  const taskPath = await resolveContainedTask(root, taskRef)
  if (taskPath === undefined) {
    return truncate(renderBreadcrumb(undefined, 'task_error', bodies.get('task_error') || GENERIC_BODY), maxChars)
  }
  const record = await readTaskRecord(taskPath)
  if (record === undefined) {
    return truncate(renderBreadcrumb(basename(taskPath), 'task_error', bodies.get('task_error') || GENERIC_BODY), maxChars)
  }

  return truncate(
    renderBreadcrumb(record.id, record.status, bodies.get(record.status.toLowerCase()) || GENERIC_BODY),
    maxChars,
  )
}

/** Find a project root that has both Trellis and dsh initialization markers. */
export async function findDshTrellisRoot(cwd) {
  const root = await findTrellisRoot(cwd)
  if (root === undefined || !(await isDshInitialised(root))) return undefined
  return root
}

/** Resolve the active task only when both project markers and task.json are valid. */
export async function activeTrellisTask(cwd, sessionId) {
  const root = await findDshTrellisRoot(cwd)
  if (root === undefined) return undefined
  const taskRef = await resolveActiveTask(root, sessionId)
  if (taskRef === undefined) return undefined
  return activeTrellisTaskRef(root, taskRef)
}

/** Resolve a task reference under a known DSH Trellis root. */
export async function activeTrellisTaskRef(root, taskRef) {
  const taskPath = await resolveContainedTask(root, taskRef)
  if (taskPath === undefined) return undefined
  const record = await readTaskRecord(taskPath)
  if (record === undefined) return undefined
  return { root, taskRef, taskPath, record }
}

/** Parse manifest JSONL into complete, readable rows. */
export function renderManifestEntries(raw) {
  if (raw === undefined) return []
  const entries = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const entry = JSON.parse(trimmed)
      if (typeof entry !== 'object' || entry === null || typeof entry.file !== 'string' || entry.file === '') continue
      const reason = typeof entry.reason === 'string' ? entry.reason : ''
      entries.push(reason === '' ? `- \`${entry.file}\`` : `- \`${entry.file}\` — ${reason}`)
    } catch {
      // Ignore malformed JSONL rows; other curated entries remain useful.
    }
  }
  return entries
}

/** Read a role brief and as much whole manifest context as fits. */
export async function buildRoleBriefing({ root, taskRef, role, budget, readText: read = readText, rolesDirectory = join(dirname(fileURLToPath(import.meta.url)), 'roles') }) {
  if (!ROLE_SET.has(role)) return undefined
  const template = await read(join(rolesDirectory, `${role}.md`), MAX_FILE_BYTES.role)
  if (template === undefined) return undefined

  const taskPath = await resolveContainedTask(root, taskRef)
  if (taskPath === undefined) return undefined
  const core = `${template.trimEnd()}\n\nActive task: ${taskPath}\n`
  if (role === 'research') return core

  const manifestPath = await taskFile(taskPath, `${role}.jsonl`)
  const manifestRaw = manifestPath === undefined ? undefined : await read(manifestPath, MAX_FILE_BYTES.manifest)
  const entries = renderManifestEntries(manifestRaw)
  if (entries.length === 0) {
    return `${core}\n## Curated context\n\nNo \`${role}.jsonl\` entries are curated for this task. Read \`prd.md\` and any \`design.md\` / \`implement.md\` present in the task directory.\n`
  }

  const prefix = `${core}\n## Curated context\n\nRead each listed file before working:\n\n`
  const omissionPlaceholder = '\n… additional manifest entries omitted to fit the role-context budget.\n'
  let included = []
  for (let index = 0; index < entries.length; index += 1) {
    const candidate = [...included, entries[index]]
    const omitted = entries.length - candidate.length
    const suffix = omitted > 0 ? omissionPlaceholder : '\n'
    if (Number.isFinite(budget) && budget > 0 && prefix.length + candidate.join('\n').length + suffix.length > budget) break
    included = candidate
  }

  const omitted = entries.length - included.length
  const suffix = omitted > 0
    ? `\n… ${omitted} manifest entr${omitted === 1 ? 'y' : 'ies'} omitted to fit the ${budget}-character role-context budget.\n`
    : '\n'
  return `${prefix}${included.join('\n')}${suffix}`
}

/** Read one role only from the first line of the child's first prompt. */
export function detectRole(prompt) {
  const firstLine = prompt.split('\n', 1)[0].replace(/\r$/, '')
  const match = ROLE_MARKER.exec(firstLine)
  if (match === null) return undefined
  const role = (match[1] ?? '').toLowerCase()
  return ROLE_SET.has(role) ? role : undefined
}

export function detectTaskRef(prompt) {
  const lines = String(prompt).split(/\r?\n/)
  const match = TASK_MARKER.exec(lines[1] ?? '')
  // Trailing spaces can belong to the selected directory. Removing them could
  // bind the child to a different task with a nearly identical name.
  const value = match?.[1]
  return value?.trim() ? value : undefined
}

/** Remove caller role/task lines and add the selected internal markers. */
export function markRolePrompt(prompt, role, taskRef) {
  if (!ROLE_SET.has(role)) throw new TypeError(`unsupported Trellis role: ${String(role)}`)
  if (typeof taskRef === 'string' && /[\r\n]/.test(taskRef)) throw new Error('Trellis task binding must fit on one line')
  const body = String(prompt)
    .replace(/^[ \t]*trellis-role:[ \t]*[a-z]+[ \t]*(?:\r?\n|$)/i, '')
    .replace(/^[ \t]*trellis-task:[ \t]*[^\r\n]+[ \t]*(?:\r?\n|$)/i, '')
    .trimStart()
  const binding = typeof taskRef === 'string' && taskRef.trim() !== '' ? `trellis-task: ${taskRef}\n` : ''
  return `trellis-role: ${role}\n${binding}${body}`
}

function isChildSession(header) {
  return header.origin === 'subagent' || header.delegationDepth > 0
}

function spawnMode(ctx) {
  const provider = ctx.subagents?.getProvider?.('spawn')
  if (provider?.continuable !== false && typeof provider?.prepareContinuable === 'function') return 'legacy'
  if (provider?.continuable === true) return 'relay'
  return undefined
}

// DSH 0.4 prepends its own text block to a parent's relay. Do not search arbitrary
// blocks, user follow-ups or quoted tool output for something that looks like a role.
function initialTaskPrompt(message, parentId, legacy) {
  if (!validSessionId(parentId) || message?.role !== 'user') return undefined
  const { source, content } = message
  const first = content?.[0]
  if (first?.type !== 'text' || typeof first.text !== 'string') return undefined
  if (source?.kind === 'agent-message') {
    if (source.senderSessionId !== parentId || source.form !== 'relay') return undefined
    if (/^Agent [^\r\n]+ sent a message: $/.test(first.text)) {
      return content[1]?.type === 'text' ? content[1].text : undefined
    }
    return first.text
  }
  if (legacy && source?.kind === 'user' && (source.senderSessionId === undefined || source.senderSessionId === parentId)) return first.text
  return undefined
}

/** Create one identified, immutable context message for a dispatched child role. */
function createRoleContextMessage(text, createUserMessage) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'trellis-role-briefing', form: 'instructions' },
  })
}

/** Resolve and load the public APIs from the running DSH installation. */
export async function loadDshApis({
  installDir = process.env.DSH_INSTALL_DIR,
  resourcesPath = process.resourcesPath,
  createRequireImpl = createRequire,
  importModule = specifier => import(specifier),
} = {}) {
  const resolvedInstallDir = typeof installDir === 'string' && installDir !== ''
    ? installDir
    : typeof resourcesPath === 'string' && resourcesPath !== ''
      ? join(resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
      : undefined
  if (resolvedInstallDir === undefined) {
    throw new Error('DSH_INSTALL_DIR and Electron resources path are unavailable')
  }
  const anchoredRequire = createRequireImpl(join(resolvedInstallDir, 'package.json'))
  const toolsPath = anchoredRequire.resolve('@deepseek-ai/dsh-tools')
  const subagentsPath = anchoredRequire.resolve('@deepseek-ai/dsh-subagent')
  const llmPath = anchoredRequire.resolve('@deepseek-ai/dsh-llm')
  const yaml = anchoredRequire('js-yaml')
  const [toolsModule, subagentsModule, llmModule] = await Promise.all([
    importModule(pathToFileURL(toolsPath).href),
    importModule(pathToFileURL(subagentsPath).href),
    importModule(pathToFileURL(llmPath).href),
  ])
  if (typeof toolsModule.defineTool !== 'function') throw new Error('DSH dsh-tools public defineTool export is unavailable')
  if (typeof subagentsModule.SubagentError !== 'function') throw new Error('DSH subagent public API is unavailable')
  if (typeof llmModule.createUserMessage !== 'function') throw new Error('DSH dsh-llm public createUserMessage export is unavailable')
  if (typeof yaml.load !== 'function') throw new Error('DSH js-yaml public load API is unavailable')
  return { defineTool: toolsModule.defineTool, createUserMessage: llmModule.createUserMessage, yamlLoad: yaml.load }
}

function configValue(config, key, fallback) {
  if (typeof config !== 'object' || config === null) return fallback
  const value = config[key]
  return value === undefined ? fallback : value
}

function configLimit(config, key, fallback, maximum) {
  const value = configValue(config, key, fallback)
  if (!Number.isSafeInteger(value) || value < 1) return fallback
  return Math.min(value, maximum)
}

// ToolStep.capture runs before agent/pre-step in DSH 0.4. Registry lookups are
// synchronous: check just the two markers and bounded metadata, never the workflow
// or role documents. The async execution path below revalidates independently.
function hasActiveTask(session) {
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || !cwd || !validSessionId(session.id)) return false
  const regular = (path, limit = Infinity) => {
    const info = statSync(path, { throwIfNoEntry: false })
    return info?.isFile() && info.size <= limit
  }
  try {
    let root = realpathSync.native(cwd)
    if (!statSync(root).isDirectory()) return false
    while (!statSync(join(root, '.trellis', 'workflow.md'), { throwIfNoEntry: false })) {
      const parent = dirname(root)
      if (root === parent) return false
      root = parent
    }
    if (!regular(join(root, '.trellis', 'workflow.md')) || !regular(join(root, '.dsh/skills/trellis-start/SKILL.md'))) return false
    const pointer = join(root, '.trellis/.runtime/sessions', `dsh_${session.id}.json`)
    if (!regular(pointer, MAX_FILE_BYTES.pointer)) return false
    const candidate = resolveTaskPath(root, parsePointer(readFileSync(pointer, 'utf8')))
    if (!candidate) return false
    const tasks = realpathSync.native(join(root, '.trellis/tasks'))
    const task = realpathSync.native(candidate)
    if (!isPathWithin(root, tasks) || !isPathWithin(tasks, task)) return false
    const file = realpathSync.native(join(task, 'task.json'))
    return isPathWithin(task, file) && regular(file, MAX_FILE_BYTES.task) &&
      parseTaskRecord(readFileSync(file, 'utf8'), task) !== undefined
  } catch {
    return false
  }
}

/** Include one stable definition while preserving inherited scope restrictions. */
function scopedDispatch(ctx, tool, live) {
  const checks = new WeakMap()
  function visible(agent) {
    if (!live()) return false
    // As with DSH AgentToolRegistry, the unscoped catalog reserves the name for
    // preset restrictions. It is not a model step; execution requires an Agent.
    if (agent === undefined) return true
    const session = agent?.session
    if (!session?.header || isChildSession(session.header) || !spawnMode(ctx)) return false
    const { seq } = session
    const prior = checks.get(agent)
    const now = performance.now()
    if (Number.isSafeInteger(seq) && prior?.seq === seq && prior.session === session && now - prior.at < 100) return prior.active
    const active = hasActiveTask(session)
    checks.set(agent, { session, seq, at: now, active })
    return active
  }
  return {
    get: (name, scope) => name === tool.name && visible(scope) ? tool : undefined,
    getAll: scope => visible(scope) ? [tool] : [],
  }
}

/** Build the model-facing Trellis dispatcher using the loaded DSH tool factory. */
export function createTrellisDispatchTool({ ctx, defineTool, live = () => true }) {
  const taskForAgent = async agent => activeTrellisTask(agent?.session?.header?.cwd, agent?.session?.id)

  return defineTool({
    name: 'trellis_dispatch',
    description: 'Delegate one Trellis implement, check, or research task to a local DSH subagent. Choose the role that matches the work; the active Trellis task and role instructions are supplied automatically. Use the general subagent tool for non-Trellis delegation.',
    parameters: {
      role: {
        type: 'string',
        enum: [...ROLES],
        required: true,
        description: 'Trellis role: implement changes, check completed changes, or research without editing code.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Short display label for the delegated Trellis work.',
      },
      prompt: {
        type: 'string',
        required: true,
        description: 'Complete task instructions and deliverable for the selected role.',
      },
      cwd: {
        type: 'string',
        description: 'Optional initial child working directory inside the active Trellis project. Omit to use the parent session directory.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `started Trellis subagent ${value.name}` }],
    },
    async execute(args, exec) {
      const parent = exec.agent
      if (parent === undefined) throw new Error('trellis_dispatch requires a calling Agent')
      if (isChildSession(parent.session.header)) throw new Error('Trellis dispatch is limited to one level')
      if (!live()) throw new Error('Trellis dispatch is no longer available')
      if (typeof args.prompt !== 'string' || args.prompt.trim() === '') throw new Error('trellis_dispatch prompt must not be empty')
      if (!ROLE_SET.has(args.role)) throw new Error(`unsupported Trellis role: ${String(args.role)}`)
      const active = await taskForAgent(parent)
      if (active === undefined) throw new Error('trellis_dispatch requires an active task in a DSH-initialized Trellis project')
      if (exec.signal.aborted) throw exec.signal.reason ?? new Error('Trellis dispatch was cancelled')
      const parentCwd = parent.session.header.cwd
      const childCwd = await canonicalPath(typeof args.cwd === 'string' && args.cwd !== ''
        ? (isAbsolute(args.cwd) ? resolve(args.cwd) : resolve(parentCwd, args.cwd))
        : parentCwd)
      if (childCwd === undefined || !isPathWithin(active.root, childCwd)) {
        throw new Error('Trellis subagent cwd must remain inside the active Trellis project and exist on disk')
      }
      if (await findDshTrellisRoot(childCwd) !== active.root) {
        throw new Error('Trellis subagent cwd must use the same Trellis root as its parent; nested projects are not supported')
      }
      const current = await taskForAgent(parent)
      if (current?.taskPath !== active.taskPath || current.record.id !== active.record.id) {
        throw new Error('The active Trellis task changed before dispatch; review it and retry')
      }
      if (exec.signal.aborted) throw exec.signal.reason ?? new Error('Trellis dispatch was cancelled')
      if (!live() || !spawnMode(ctx)) throw new Error('the local DSH spawn subagent provider is unavailable')
      const started = await ctx.subagents.startActivation({
        provider: 'spawn',
        label: args.description.trim().slice(0, 32) || `trellis-${args.role}`,
        cwd: childCwd,
        prompt: [{ type: 'text', text: markRolePrompt(args.prompt, args.role, active.taskPath) }],
        parent,
        signal: exec.signal,
        delivery: 'parent',
        maxDepth: 1,
      })
      return { name: started.name }
    },
  })
}

/** Install the current-turn runtime-context provider and child role brief hook. */
export async function apply(ctx, config, loadDshApisImpl = loadDshApis) {
  if (!configValue(config, 'enabled', true)) return
  const maxChars = configLimit(config, 'maxChars', 4000, 64 * 1024)
  const roleBudget = configLimit(config, 'roleBudgetChars', 12000, 64 * 1024)
  const briefRoles = configValue(config, 'briefDispatchedRoles', true) !== false
  const turnState = new WeakMap()
  const briefed = new WeakSet()
  let legacyMessages = () => false
  let yamlLoad = () => undefined
  let createUserMessage

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
    const header = agent.session.header

    if (isChildSession(header)) {
      if (!briefRoles || typeof createUserMessage !== 'function' || turn !== 1 || step !== 1 || briefed.has(agent) || signal.aborted) return next()
      let briefing
      try {
        const legacy = legacyMessages()
        const prompt = initialTaskPrompt(messages[0], header.parentSession, legacy)
        if (typeof prompt !== 'string') return next()
        const role = detectRole(prompt)
        if (role === undefined || typeof header.cwd !== 'string' || header.cwd === '' || typeof header.parentSession !== 'string') return next()
        const boundTask = detectTaskRef(prompt)
        if (boundTask === undefined && (!legacy || /^[ \t]*trellis-task:/i.test(prompt.split(/\r?\n/, 2)[1] ?? ''))) return next()
        const boundRoot = boundTask === undefined ? undefined : await findDshTrellisRoot(header.cwd)
        const active = boundTask === undefined
          ? await activeTrellisTask(header.cwd, header.parentSession)
          : boundRoot === undefined ? undefined : await activeTrellisTaskRef(boundRoot, boundTask)
        if (active === undefined) return next()
        briefing = await buildRoleBriefing({ root: active.root, taskRef: active.taskRef, role, budget: roleBudget })
      } catch (error) {
        ctx.logger?.debug?.('Trellis role briefing was skipped', error)
        return next()
      }
      if (briefing === undefined || signal.aborted) return next()
      const downstream = await next()
      if (downstream.kind !== 'enter') return downstream
      try {
        const contextMessage = createRoleContextMessage(briefing, createUserMessage)
        briefed.add(agent)
        return { ...downstream, messages: [...downstream.messages, contextMessage] }
      } catch (error) {
        ctx.logger?.debug?.('Trellis role message could not be constructed', error)
        return downstream
      }
    }

    if (signal.aborted) return next()
    const cached = turnState.get(agent)
    if (cached?.turn !== turn) {
      let text
      try {
        const root = await findDshTrellisRoot(header.cwd)
        if (root !== undefined) {
          const directUserText = messageText(messages, message => message?.source?.kind === 'user')
          text = await workflowStateFor({
            root,
            sessionId: agent.session.id,
            prompt: directUserText,
            maxChars,
            yamlLoad,
          })
        }
      } catch (error) {
        ctx.logger?.debug?.('Trellis workflow state was skipped', error)
      }
      if (signal.aborted) return next()
      turnState.set(agent, { turn, text })
    }
    return next()
  })

  const registerRuntimeContext = promptCtx => {
    if (typeof promptCtx.systemPrompt?.context !== 'function') return
    const register = () => promptCtx.systemPrompt.context({
      name: 'trellis:workflow-state',
      order: 300,
      interpolate: false,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        const header = agent.session.header
        if (isChildSession(header)) return ''
        return turnState.get(agent)?.text ?? ''
      },
    })
    if (typeof promptCtx.effect === 'function') promptCtx.effect(register, 'trellis-workflow-state.context')
    else register()
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], registerRuntimeContext)
  } else if (ctx.systemPrompt !== undefined) {
    registerRuntimeContext(ctx)
  }

  let apis
  try {
    apis = await loadDshApisImpl()
    yamlLoad = apis.yamlLoad
    createUserMessage = apis.createUserMessage
  } catch (error) {
    ctx.logger?.debug?.('Trellis dispatch tool was not registered because DSH APIs could not be resolved', error)
    return
  }

  const registerTool = toolCtx => {
    if (typeof toolCtx.subagents?.startActivation !== 'function') return
    const register = () => {
      let enabled = true
      const live = () => enabled
      const definition = createTrellisDispatchTool({ ctx: toolCtx, defineTool: apis.defineTool, live })
      const { tools } = toolCtx
      let dispose
      if (typeof tools?.include === 'function') {
        dispose = tools.include(scopedDispatch(toolCtx, definition, live))
      } else if (typeof tools?.register === 'function') {
        // Older DSH accepts async per-Agent predicates instead of a live source.
        dispose = tools.register(definition, {
          async when({ agent, signal }) {
            if (!enabled || signal.aborted || !agent?.session?.header || isChildSession(agent.session.header)) return false
            const task = await activeTrellisTask(agent.session.header.cwd, agent.session.id).catch(() => undefined)
            return enabled && !signal.aborted && task !== undefined && !!spawnMode(toolCtx)
          },
        })
      } else return () => {}
      legacyMessages = () => enabled && spawnMode(toolCtx) === 'legacy'
      return () => {
        enabled = false
        if (typeof dispose === 'function') return dispose()
      }
    }
    if (typeof toolCtx.effect === 'function') toolCtx.effect(register, 'trellis-workflow-state.dispatch-tool')
    else register()
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools', 'subagents'], registerTool)
  } else if (ctx.tools !== undefined && ctx.subagents !== undefined) {
    registerTool(ctx)
  }
}
