import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import {
  ROLES,
  activeTrellisTask,
  activeTrellisTaskRef,
  apply,
  buildRoleBriefing,
  createTrellisDispatchTool,
  detectRole,
  detectTaskRef,
  findDshTrellisRoot,
  loadDshApis,
  markRolePrompt,
  parseBreadcrumbs,
  promptSkips,
  renderManifestEntries,
  renderBreadcrumb,
  resolveContainedTask,
  resolveSkipKeyword,
  truncate,
  workflowStateFor,
} from '../index.js'

const WORKFLOW = `[workflow-state:no_task]\nNo active task.\n[/workflow-state:no_task]\n\n[workflow-state:planning]\nPlan before code.\n[/workflow-state:planning]\n\n[workflow-state:in_progress]\nImplement and check.\n[/workflow-state:in_progress]\n\n[workflow-state:task_error]\nRepair the task record.\n[/workflow-state:task_error]\n`

async function projectFixture(t, { status = 'planning', skipKeyword = 'no-trellis' } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-trellis-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const taskRef = '.trellis/tasks/sample-task'
  const taskPath = join(root, taskRef)
  await mkdir(join(root, '.dsh', 'skills', 'trellis-start'), { recursive: true })
  await mkdir(taskPath, { recursive: true })
  await mkdir(join(root, '.trellis', '.runtime', 'sessions'), { recursive: true })
  await writeFile(join(root, '.dsh', 'skills', 'trellis-start', 'SKILL.md'), 'initialized\n')
  await writeFile(join(root, '.trellis', 'workflow.md'), WORKFLOW)
  await writeFile(join(root, '.trellis', 'config.yaml'), `prompt_injection:\n  skip_keyword: "${skipKeyword}"\n`)
  await writeFile(join(taskPath, 'task.json'), JSON.stringify({ id: 'sample-task', status }))
  await writeFile(join(taskPath, 'prd.md'), '# Requirements\n')
  await writeFile(join(taskPath, 'design.md'), '# Design\n')
  await writeFile(join(taskPath, 'implement.md'), '# Plan\n')
  await writeFile(join(taskPath, 'implement.jsonl'), JSON.stringify({ file: '.trellis/spec/implement.md', reason: 'Implementation rules' }) + '\n')
  await writeFile(join(taskPath, 'check.jsonl'), JSON.stringify({ file: '.trellis/spec/check.md', reason: 'Review rules' }) + '\n')
  await writeFile(join(root, '.trellis', '.runtime', 'sessions', 'dsh_parent-session.json'), JSON.stringify({ current_task: taskRef }))
  return { root, taskRef, taskPath }
}

function makeAgent({ cwd, id = 'parent-session', origin, parentSession, delegationDepth = 0 }) {
  return {
    session: {
      id,
      header: { cwd, origin, parentSession, delegationDepth },
    },
  }
}

function makeHarnessContext() {
  const listeners = new Map()
  const promptContexts = []
  const registrations = []
  const activations = []
  const provider = { prepareContinuable: async () => ({}) }
  const subagents = {
    getProvider: name => name === 'spawn' ? provider : undefined,
    startActivation: async request => {
      activations.push(request)
      return { name: 'agent-1' }
    },
  }
  const systemPrompt = { context: contribution => promptContexts.push(contribution) }
  const tools = {
    register: (definition, options) => registrations.push({ definition, options }),
  }
  const ctx = {
    logger: { debug() {} },
    on(event, listener) { listeners.set(event, listener) },
    effect(setup) { return setup() },
    inject(services, callback) {
      callback({ systemPrompt, tools, subagents, logger: ctx.logger })
    },
  }
  return { ctx, listeners, promptContexts, registrations, activations, provider }
}

function textMessage(text, source = { kind: 'user' }) {
  return { role: 'user', source, content: [{ type: 'text', text }] }
}

async function prepareToolApis() {
  return loadDshApis()
}

test('workflow breadcrumb parser keeps workflow.md as the source', () => {
  const blocks = parseBreadcrumbs(WORKFLOW)
  assert.equal(blocks.get('planning'), 'Plan before code.')
  assert.equal(blocks.get('in_progress'), 'Implement and check.')
  assert.equal(blocks.get('no_task'), 'No active task.')
})

test('skip keyword reads nested YAML and enforces standalone matching', async t => {
  const apis = await prepareToolApis()
  const yamlText = 'prompt_injection:\n  skip_keyword: "pause-trellis"\n'
  assert.equal(resolveSkipKeyword(yamlText, apis.yamlLoad), 'pause-trellis')
  assert.equal(resolveSkipKeyword('bad: [yaml', apis.yamlLoad), 'no-trellis')
  assert.equal(promptSkips('please PAUSE-TRELLIS now', 'pause-trellis'), true)
  assert.equal(promptSkips('pause-trellisfoo', 'pause-trellis'), false)
  assert.equal(promptSkips('not present', ''), false)
  t.assert.ok(true)
})

test('project gate requires both Trellis and dsh initialization markers', async t => {
  const { root } = await projectFixture(t)
  assert.equal(await findDshTrellisRoot(root), root)
  await rm(join(root, '.dsh', 'skills', 'trellis-start', 'SKILL.md'))
  assert.equal(await findDshTrellisRoot(root), undefined)
  await writeFile(join(root, '.dsh', 'skills', 'trellis-start', 'SKILL.md'), 'initialized\n')
  await rm(join(root, '.trellis', 'workflow.md'))
  assert.equal(await findDshTrellisRoot(root), undefined)
})

test('workflow state reflects active task and handles no_task / task_error', async t => {
  const apis = await prepareToolApis()
  const { root, taskPath } = await projectFixture(t)
  const options = { root, sessionId: 'parent-session', prompt: 'continue', maxChars: 4000, yamlLoad: apis.yamlLoad }
  assert.match(await workflowStateFor(options), /Task: sample-task \(planning\)/)
  await writeFile(join(taskPath, 'task.json'), JSON.stringify({ id: 'sample-task', status: 'in_progress' }))
  assert.match(await workflowStateFor(options), /Implement and check\./)
  await rm(join(taskPath, 'task.json'))
  assert.match(await workflowStateFor(options), /task_error/)
  await rm(join(root, '.trellis', '.runtime', 'sessions', 'dsh_parent-session.json'))
  assert.match(await workflowStateFor(options), /Status: no_task/)
})

test('task pointers cannot escape the project task directory', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  await writeFile(
    join(root, '.trellis', '.runtime', 'sessions', 'dsh_parent-session.json'),
    JSON.stringify({ current_task: '../../outside-task' }),
  )
  const state = await workflowStateFor({ root, sessionId: 'parent-session', prompt: '', maxChars: 4000, yamlLoad: apis.yamlLoad })
  assert.match(state, /task_error/)
  assert.equal(await activeTrellisTask(root, 'parent-session'), undefined)
})

test('workflow state skip keyword suppresses only the Trellis contribution', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  const text = await workflowStateFor({
    root,
    sessionId: 'parent-session',
    prompt: 'please no-trellis for this answer',
    maxChars: 4000,
    yamlLoad: apis.yamlLoad,
  })
  assert.equal(text, undefined)
})

test('role markers are validated and always placed first', () => {
  assert.deepEqual(ROLES, ['implement', 'check', 'research'])
  assert.equal(detectRole('trellis-role: CHECK\nDo the review'), 'check')
  assert.equal(detectRole('Context says trellis-role: check\nDo it'), undefined)
  assert.equal(markRolePrompt('trellis-role: research\nDo the work', 'implement'), 'trellis-role: implement\nDo the work')
  assert.throws(() => markRolePrompt('Do the work', 'other'), /unsupported Trellis role/)
})

test('manifest rendering ignores malformed lines and keeps whole entries', () => {
  const rows = renderManifestEntries([
    JSON.stringify({ file: '.trellis/spec/a.md', reason: 'Need this' }),
    '{not json}',
    JSON.stringify({ file: '.trellis/spec/b.md' }),
  ].join('\n'))
  assert.deepEqual(rows, ['- `.trellis/spec/a.md` — Need this', '- `.trellis/spec/b.md`'])
})

test('research brief is isolated; implement brief preserves core and whole manifest entries', async t => {
  const { root, taskPath } = await projectFixture(t)
  const roleDirectory = join(root, 'roles')
  await mkdir(roleDirectory)
  await writeFile(join(roleDirectory, 'research.md'), '# Research rules\nDo not edit code.\n')
  await writeFile(join(roleDirectory, 'implement.md'), '# Implement rules\nDo the task safely.\n')
  await writeFile(join(roleDirectory, 'check.md'), '# Check rules\nReview the actual diff.\n')
  let researchManifestRead = false
  const read = async (path, maxBytes) => {
    if (path.endsWith('research.jsonl')) researchManifestRead = true
    return readFile(path, 'utf8').then(text => Buffer.byteLength(text) <= maxBytes ? text : undefined).catch(() => undefined)
  }
  const research = await buildRoleBriefing({ root, taskRef: '.trellis/tasks/sample-task', role: 'research', budget: 20, rolesDirectory: roleDirectory, readText: read })
  assert.match(research, /Research rules/)
  assert.match(research, /Active task:/)
  assert.equal(researchManifestRead, false)
  const implement = await buildRoleBriefing({ root, taskRef: '.trellis/tasks/sample-task', role: 'implement', budget: 1000, rolesDirectory: roleDirectory })
  assert.match(implement, /Implement rules/)
  assert.match(implement, /Active task:/)
  assert.match(implement, /\.trellis\/spec\/implement\.md/)
  assert.equal(implement.includes('truncated'), false)
  await writeFile(join(taskPath, 'implement.jsonl'), [
    JSON.stringify({ file: '.trellis/spec/first.md', reason: 'First rule' }),
    JSON.stringify({ file: '.trellis/spec/second.md', reason: 'Second rule' }),
  ].join('\n') + '\n')
  const overBudget = await buildRoleBriefing({ root, taskRef: '.trellis/tasks/sample-task', role: 'implement', budget: 100, rolesDirectory: roleDirectory })
  assert.match(overBudget, /Implement rules/)
  assert.match(overBudget, /Active task:/)
  assert.match(overBudget, /2 manifest entries omitted/)
  assert.equal(overBudget.includes('.trellis/spec/first.m'), false)
  const checkBrief = await buildRoleBriefing({ root, taskRef: '.trellis/tasks/sample-task', role: 'check', budget: 1000, rolesDirectory: roleDirectory })
  assert.match(checkBrief, /Check rules/)
  assert.match(checkBrief, /\.trellis\/spec\/check\.md/)
  await rm(join(taskPath, 'check.jsonl'))
  const emptyCheck = await buildRoleBriefing({ root, taskRef: '.trellis/tasks/sample-task', role: 'check', budget: 1000, rolesDirectory: roleDirectory })
  assert.match(emptyCheck, /No `check\.jsonl` entries are curated/)
  assert.match(emptyCheck, /Read `prd\.md`/)
  assert.equal(basename(taskPath), 'sample-task')
})

test('dispatch tool calls local spawn with a role marker and exact parent/signal', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  const captured = []
  const provider = { prepareContinuable: async () => ({}) }
  const ctx = {
    subagents: {
      getProvider: name => name === 'spawn' ? provider : undefined,
      startActivation: async request => {
        captured.push(request)
        return { name: 'agent-1' }
      },
    },
  }
  const tool = createTrellisDispatchTool({ ctx, defineTool: apis.defineTool })
  const parent = makeAgent({ cwd: root })
  const controller = new AbortController()
  const args = { role: 'implement', description: 'Implement core fix', prompt: 'Change the code and run tests.' }
  await assert.rejects(
    tool.execute({ ...args, role: 'unlisted' }, { agent: parent, signal: controller.signal }),
    /invalid arguments/,
  )
  assert.equal(captured.length, 0)
  const result = await tool.execute(args, { agent: parent, signal: controller.signal })
  assert.deepEqual(result, { name: 'agent-1' })
  assert.equal(captured.length, 1)
  assert.equal(captured[0].provider, 'spawn')
  assert.equal(captured[0].parent, parent)
  assert.equal(captured[0].signal, controller.signal)
  assert.equal(captured[0].delivery, 'parent')
  assert.equal(captured[0].maxDepth, 1)
  assert.equal(captured[0].cwd, root)
  assert.equal(captured[0].prompt[0].text, `trellis-role: implement\ntrellis-task: ${join(root, '.trellis/tasks/sample-task')}\nChange the code and run tests.`)
  assert.match(tool.parameters.properties.role.enum.join(','), /implement,check,research/)
})

test('dispatch tool fails without an active task and does not start a child', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  await rm(join(root, '.trellis', '.runtime', 'sessions', 'dsh_parent-session.json'))
  let starts = 0
  const ctx = {
    subagents: {
      getProvider: () => ({ prepareContinuable() {} }),
      startActivation: async () => { starts += 1; return { name: 'unexpected' } },
    },
  }
  const tool = createTrellisDispatchTool({ ctx, defineTool: apis.defineTool })
  await assert.rejects(
    tool.execute({ role: 'check', description: 'Review', prompt: 'Review this.' }, { agent: makeAgent({ cwd: root }), signal: new AbortController().signal }),
    /requires an active task/,
  )
  assert.equal(starts, 0)
})

test('dispatch tool fails closed when the local spawn provider is unavailable', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  let starts = 0
  const ctx = {
    subagents: {
      getProvider: () => undefined,
      startActivation: async () => { starts += 1; return { name: 'unexpected' } },
    },
  }
  const tool = createTrellisDispatchTool({ ctx, defineTool: apis.defineTool })
  await assert.rejects(
    tool.execute({ role: 'research', description: 'Research API', prompt: 'Investigate it.' }, { agent: makeAgent({ cwd: root }), signal: new AbortController().signal }),
    /spawn subagent provider is unavailable/,
  )
  assert.equal(starts, 0)
})

test('current-turn cache refreshes once per turn and uses dynamic context, not appended messages', async t => {
  const { root, taskPath } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true, briefDispatchedRoles: false })
  const listener = harness.listeners.get('agent/pre-step')
  assert.equal(typeof listener, 'function')
  assert.equal(harness.promptContexts.length, 1)
  const agent = makeAgent({ cwd: root })
  const userMessages = [textMessage('Please continue.')]
  let nextCount = 0
  const next = messages => async () => { nextCount += 1; return { kind: 'enter', messages: [...messages] } }
  const first = await listener({ agent, messages: userMessages, turn: 1, step: 1, signal: new AbortController().signal }, next(userMessages))
  assert.equal(first.messages.length, userMessages.length)
  assert.match(harness.promptContexts[0].text({ agent }), /Task: sample-task \(planning\)/)

  await writeFile(join(taskPath, 'task.json'), JSON.stringify({ id: 'sample-task', status: 'in_progress' }))
  const continuation = await listener({ agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal }, next([]))
  assert.equal(continuation.messages.length, 0)
  assert.match(harness.promptContexts[0].text({ agent }), /Task: sample-task \(planning\)/)

  await listener({ agent, messages: [textMessage('Next user turn.')], turn: 2, step: 1, signal: new AbortController().signal }, next([textMessage('Next user turn.')]))
  assert.match(harness.promptContexts[0].text({ agent }), /Task: sample-task \(in_progress\)/)
  assert.equal(nextCount, 3)
})

test('opt-out turn and child context stay isolated', async t => {
  const { root } = await projectFixture(t)
  const harness = makeHarnessContext()
  const otherContribution = { name: 'other:context', text: () => 'Keep other runtime context' }
  harness.promptContexts.push(otherContribution)
  await apply(harness.ctx, { enabled: true, briefDispatchedRoles: false })
  const listener = harness.listeners.get('agent/pre-step')
  const context = harness.promptContexts.find(entry => entry.name === 'trellis:workflow-state')
  const parent = makeAgent({ cwd: root })
  await listener({ agent: parent, messages: [textMessage('no-trellis')], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(context.text({ agent: parent }), '')
  assert.equal(otherContribution.text(), 'Keep other runtime context')
  const quoted = makeAgent({ cwd: root, id: 'quoted-session' })
  await listener({ agent: quoted, messages: [textMessage('no-trellis', { kind: 'tool-context' })], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  assert.match(context.text({ agent: quoted }), /Status: no_task/)
  const child = makeAgent({ cwd: root, id: 'child-session', origin: 'subagent', delegationDepth: 1, parentSession: 'parent-session' })
  assert.equal(context.text({ agent: child }), '')
})

test('unmarked ordinary child is unchanged; marked child receives its role brief', async t => {
  const { root } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true, briefDispatchedRoles: true })
  const listener = harness.listeners.get('agent/pre-step')
  const child = makeAgent({ cwd: root, id: 'child-session', origin: 'subagent', delegationDepth: 1, parentSession: 'parent-session' })
  const original = [textMessage('ordinary task')]
  const ordinary = await listener({ agent: child, messages: original, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: original }))
  assert.equal(ordinary.messages.length, 1)
  const marked = [textMessage('trellis-role: research\nInvestigate this.')]
  const dispatched = await listener({ agent: child, messages: marked, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: marked }))
  assert.equal(dispatched.messages.length, 2)
  assert.equal(dispatched.messages[1].source.kind, 'trellis-role-briefing')
  assert.match(dispatched.messages[1].content[0].text, /Trellis Research Role/)
  assert.match(dispatched.messages[1].content[0].text, /Active task: .*sample-task/)
  assert.doesNotMatch(dispatched.messages[1].content[0].text, /\.trellis\/spec\/(?:implement|check)\.md/)
  assert.doesNotMatch(dispatched.messages[1].content[0].text, /## Curated context/)
  let downstreamCalls = 0
  await assert.rejects(
    listener({ agent: child, messages: marked, turn: 2, step: 1, signal: new AbortController().signal }, async () => {
      downstreamCalls += 1
      throw new Error('downstream failure')
    }),
    /downstream failure/,
  )
  assert.equal(downstreamCalls, 1)
})

test('loadDshApis fails closed when both runtime install paths are missing', async () => {
  await assert.rejects(
    loadDshApis({ installDir: '', resourcesPath: '' }),
    /DSH_INSTALL_DIR and Electron resources path are unavailable/,
  )
})

test('loadDshApis resolves public APIs from the running Desktop resources path', async () => {
  if (typeof process.resourcesPath !== 'string' || process.resourcesPath === '') return
  const apis = await loadDshApis({ installDir: '', resourcesPath: process.resourcesPath })
  assert.equal(typeof apis.defineTool, 'function')
  assert.equal(typeof apis.createUserMessage, 'function')
  assert.equal(typeof apis.yamlLoad, 'function')
})

test('loadDshApis fails closed when required public exports are missing', async () => {
  const fakeRequire = Object.assign(
    name => name === 'js-yaml' ? { load() {} } : undefined,
    { resolve: name => `/mock/${name}.js` },
  )
  await assert.rejects(
    loadDshApis({
      installDir: '/mock/dsh',
      createRequireImpl: () => fakeRequire,
      importModule: async specifier => {
        if (specifier.includes('dsh-tools')) return {}
        if (specifier.includes('dsh-subagent')) return { SubagentError: class SubagentError {} }
        return { createUserMessage() {} }
      },
    }),
    /dsh-tools public defineTool export is unavailable/,
  )
})

test('dispatcher visibility requires an initialized project, active task, and local spawn provider', async t => {
  const { root, taskRef } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  assert.equal(harness.registrations.length, 1)
  const { options } = harness.registrations[0]
  const agent = makeAgent({ cwd: root })
  const signal = new AbortController().signal
  assert.equal(await options.when({ agent, signal }), true)

  const prepareContinuable = harness.provider.prepareContinuable
  harness.provider.prepareContinuable = undefined
  assert.equal(await options.when({ agent, signal }), false)
  harness.provider.prepareContinuable = prepareContinuable

  const pointerPath = join(root, '.trellis', '.runtime', 'sessions', 'dsh_parent-session.json')
  await rm(pointerPath)
  assert.equal(await options.when({ agent, signal }), false)
  await writeFile(pointerPath, JSON.stringify({ current_task: taskRef }))

  await rm(join(root, '.dsh', 'skills', 'trellis-start', 'SKILL.md'))
  assert.equal(await options.when({ agent, signal }), false)
})

test('dispatcher rejects cwd outside the active Trellis project', async t => {
  const apis = await prepareToolApis()
  const { root } = await projectFixture(t)
  let starts = 0
  const ctx = {
    subagents: {
      getProvider: () => ({ prepareContinuable() {} }),
      startActivation: async () => { starts += 1; return { name: 'unexpected' } },
    },
  }
  const tool = createTrellisDispatchTool({ ctx, defineTool: apis.defineTool })
  await assert.rejects(
    tool.execute(
      { role: 'research', description: 'Research API', prompt: 'Investigate it.', cwd: tmpdir() },
      { agent: makeAgent({ cwd: root }), signal: new AbortController().signal },
    ),
    /cwd must remain inside/,
  )
  assert.equal(starts, 0)
})

test('project discovery resolves aliases and refuses missing or file cwd', async t => {
  const { root, taskPath } = await projectFixture(t)
  const { root: other } = await projectFixture(t)
  const alias = join(other, 'linked-project')
  await symlink(root, alias, 'dir')
  assert.equal(await findDshTrellisRoot(alias), root)
  assert.equal((await activeTrellisTask(alias, 'parent-session')).taskPath, taskPath)
  assert.equal(await findDshTrellisRoot(join(root, 'missing')), undefined)
  assert.equal(await findDshTrellisRoot(join(taskPath, 'task.json')), undefined)
})

test('task directory symlinks reject external targets but allow internal aliases', async t => {
  const { root, taskPath } = await projectFixture(t)
  const { taskPath: external } = await projectFixture(t)
  const pointer = join(root, '.trellis/.runtime/sessions/dsh_parent-session.json')
  const escaped = '.trellis/tasks/outside-link'
  await symlink(external, join(root, escaped), 'dir')
  await writeFile(pointer, JSON.stringify({ current_task: escaped }))
  assert.equal(await resolveContainedTask(root, escaped), undefined)
  assert.equal(await activeTrellisTask(root, 'parent-session'), undefined)
  assert.match(await workflowStateFor({ root, sessionId: 'parent-session', prompt: '', maxChars: 4000 }), /task_error/)
  assert.equal(await buildRoleBriefing({ root, taskRef: escaped, role: 'implement', budget: 12000 }), undefined)
  const alias = '.trellis/tasks/internal-link'
  await symlink(taskPath, join(root, alias), 'dir')
  assert.equal(await resolveContainedTask(root, alias), taskPath)
  assert.equal((await activeTrellisTaskRef(root, alias)).taskPath, taskPath)
  assert.equal(await resolveContainedTask(root, '.trellis/tasks/missing'), undefined)
})

test('the tasks container cannot itself link outside the real project', async t => {
  const { root } = await projectFixture(t)
  const { root: external } = await projectFixture(t)
  const tasks = join(root, '.trellis/tasks')
  assert.equal(await realpath(tasks), tasks)
  await rm(tasks, { recursive: true })
  await symlink(join(external, '.trellis/tasks'), tasks, 'dir')
  assert.equal(await activeTrellisTask(root, 'parent-session'), undefined)
  assert.equal(await resolveContainedTask(root, '.trellis/tasks/sample-task'), undefined)
})

test('a tasks container linked within the project preserves dispatch task binding', async t => {
  const { root } = await projectFixture(t)
  const tasks = join(root, '.trellis/tasks')
  const store = join(root, 'task-store')
  await mkdir(join(store, 'sample-task'), { recursive: true })
  await writeFile(join(store, 'sample-task/task.json'), JSON.stringify({ id: 'sample-task', status: 'planning' }))
  assert.equal(await realpath(tasks), tasks)
  await rm(tasks, { recursive: true })
  await symlink(store, tasks, 'dir')
  const active = await activeTrellisTask(root, 'parent-session')
  assert.equal(active.taskPath, join(store, 'sample-task'))
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  await harness.registrations[0].definition.execute({ role: 'research', description: 'Research', prompt: 'Investigate it.' }, {
    agent: makeAgent({ cwd: root }), signal: new AbortController().signal,
  })
  const request = harness.activations[0]
  const messages = [textMessage(request.prompt[0].text)]
  const child = makeAgent({ cwd: request.cwd, origin: 'subagent', delegationDepth: 1, parentSession: 'parent-session' })
  const result = await harness.listeners.get('agent/pre-step')({ agent: child, messages, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
  assert.equal(result.messages.length, 2)
  assert.ok(result.messages[1].content[0].text.includes(`Active task: ${active.taskPath}\n`))
})

test('task records cannot link to another task while external manifests are omitted', async t => {
  const { root, taskRef, taskPath } = await projectFixture(t)
  const { taskPath: external } = await projectFixture(t)
  const manifest = join(taskPath, 'implement.jsonl')
  await writeFile(join(external, 'implement.jsonl'), JSON.stringify({ file: 'external-secret.md' }))
  await rm(manifest)
  await symlink(join(external, 'implement.jsonl'), manifest)
  const brief = await buildRoleBriefing({ root, taskRef, role: 'implement', budget: 12000 })
  assert.match(brief, /Active task:/)
  assert.match(brief, /No `implement.jsonl` entries/)
  assert.doesNotMatch(brief, /external-secret/)
  const record = join(taskPath, 'task.json')
  await rm(record)
  await symlink(join(external, 'task.json'), record)
  assert.equal(await activeTrellisTask(root, 'parent-session'), undefined)
  assert.match(await workflowStateFor({ root, sessionId: 'parent-session', prompt: '', maxChars: 4000 }), /task_error/)
})

test('dispatch refuses missing, file, escaped, and nested project cwd before starting', async t => {
  const { root, taskPath } = await projectFixture(t)
  const { root: external } = await projectFixture(t)
  const escaped = join(root, 'external-cwd')
  await symlink(external, escaped, 'dir')
  const nested = join(root, 'nested-project')
  await mkdir(join(nested, '.trellis'), { recursive: true })
  await mkdir(join(nested, '.dsh/skills/trellis-start'), { recursive: true })
  await writeFile(join(nested, '.trellis/workflow.md'), WORKFLOW)
  await writeFile(join(nested, '.dsh/skills/trellis-start/SKILL.md'), 'initialized\n')
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  const tool = harness.registrations[0].definition
  const exec = { agent: makeAgent({ cwd: root }), signal: new AbortController().signal }
  for (const cwd of [join(root, 'missing'), join(taskPath, 'task.json'), escaped, nested]) {
    await assert.rejects(tool.execute({ role: 'check', description: 'Review', prompt: 'Review it.', cwd }, exec), /cwd must/)
  }
  // A nested project initialized only for another agent is also a different root.
  await rm(join(nested, '.dsh/skills/trellis-start/SKILL.md'))
  await assert.rejects(tool.execute({ role: 'check', description: 'Review', prompt: 'Review it.', cwd: nested }, exec), /same Trellis root/)
  assert.equal(harness.activations.length, 0)
})

test('dispatch accepts relative subdirectories and aliases inside the same real project', async t => {
  const { root } = await projectFixture(t)
  const directory = join(root, 'src')
  await mkdir(directory)
  await symlink(directory, join(root, 'src-alias'), 'dir')
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  const tool = harness.registrations[0].definition
  const exec = { agent: makeAgent({ cwd: root }), signal: new AbortController().signal }
  for (const cwd of ['src', 'src-alias']) {
    await tool.execute({ role: 'check', description: 'Review', prompt: 'Review it.', cwd }, exec)
    assert.equal(harness.activations.at(-1).cwd, directory)
  }
  await tool.execute({ role: 'research', description: 'Research', prompt: 'Investigate it.' }, { ...exec, agent: makeAgent({ cwd: directory }) })
  assert.equal(harness.activations.at(-1).cwd, directory)
})

test('a dispatched child keeps the original task after the parent pointer changes or disappears', async t => {
  const { root, taskPath } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  const tool = harness.registrations[0].definition
  await tool.execute({ role: 'implement', description: 'Implement', prompt: 'Complete the selected task.' }, {
    agent: makeAgent({ cwd: root }), signal: new AbortController().signal,
  })
  const request = harness.activations[0]
  assert.equal(detectTaskRef(request.prompt[0].text), taskPath)
  const laterTask = join(root, '.trellis/tasks/later-task')
  await mkdir(laterTask)
  await writeFile(join(laterTask, 'task.json'), JSON.stringify({ id: 'later-task', status: 'planning' }))
  await writeFile(join(laterTask, 'implement.jsonl'), JSON.stringify({ file: 'later-task-only.md' }))
  const pointer = join(root, '.trellis/.runtime/sessions/dsh_parent-session.json')
  const listener = harness.listeners.get('agent/pre-step')
  const messages = [textMessage(request.prompt[0].text)]
  for (const removePointer of [false, true]) {
    // Each case is a different child's first step, not a repeated briefing.
    const child = makeAgent({ cwd: request.cwd, id: `child-${removePointer}`, origin: 'subagent', delegationDepth: 1, parentSession: 'parent-session' })
    if (removePointer) await rm(pointer)
    else await writeFile(pointer, JSON.stringify({ current_task: '.trellis/tasks/later-task' }))
    const result = await listener({ agent: child, messages, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages, startsRequestSeries: true }))
    assert.equal(result.startsRequestSeries, true)
    assert.equal(result.messages.length, 2)
    const brief = result.messages[1].content[0].text
    assert.ok(brief.includes(`Active task: ${taskPath}\n`))
    assert.match(brief, /Implementation rules/)
    assert.doesNotMatch(brief, /later-task/)
  }
})

test('an invalid bound task never falls back to a different current task', async t => {
  const { root } = await projectFixture(t)
  const { taskPath: external } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true })
  const listener = harness.listeners.get('agent/pre-step')
  const child = makeAgent({ cwd: root, origin: 'subagent', delegationDepth: 1, parentSession: 'parent-session' })
  const messages = [textMessage(markRolePrompt('Review it.', 'check', external))]
  const result = await listener({ agent: child, messages, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
  assert.equal(result.messages, messages)
})

test('task markers replace caller bindings and are read only from the binding line', () => {
  const prompt = markRolePrompt('trellis-role: research\r\ntrellis-task: /old-task\r\nDo the work.', 'check', '/selected-task')
  assert.equal(prompt, 'trellis-role: check\ntrellis-task: /selected-task\nDo the work.')
  assert.equal(detectTaskRef(prompt), '/selected-task')
  assert.equal(detectTaskRef('trellis-role: check\nDo it.\ntrellis-task: /quoted-task'), undefined)
  assert.equal(detectTaskRef('trellis-role: check\ntrellis-task:   '), undefined)
  const exact = '/project/.trellis/tasks/example  '
  assert.equal(detectTaskRef(markRolePrompt('Check', 'check', exact)), exact)
  assert.throws(() => markRolePrompt('Check', 'check', '/project/task\nother'), /one line/)
})

test('missing DSH dispatch APIs leave workflow-state registration available', async t => {
  const { root } = await projectFixture(t)
  const harness = makeHarnessContext()
  await apply(harness.ctx, { enabled: true }, async () => { throw new Error('mock DSH API resolution failure') })
  assert.equal(typeof harness.listeners.get('agent/pre-step'), 'function')
  assert.equal(harness.promptContexts.length, 1)
  assert.equal(harness.registrations.length, 0)
  const agent = makeAgent({ cwd: root })
  await harness.listeners.get('agent/pre-step')(
    { agent, messages: [textMessage('Continue.')], turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [textMessage('Continue.')] }),
  )
  assert.match(harness.promptContexts[0].text({ agent }), /Task: sample-task \(planning\)/)
})

test('workflow caps include both tags, omission marker, and complete Unicode code points', () => {
  const text = renderBreadcrumb('demo', 'planning', '📦'.repeat(30))
  const minimum = '<workflow-state>\n…\n</workflow-state>'
  for (let cap = 1; cap <= text.length; cap++) {
    const result = truncate(text, cap)
    assert.ok(result.length <= cap)
    assert.ok(result.isWellFormed())
    if (cap < minimum.length) assert.equal(result, '')
    else if (cap < text.length) assert.match(result, /^<workflow-state>\n[\s\S]*…\n<\/workflow-state>$/)
    else assert.equal(result, text)
  }
})

test('the real DSH context renderer treats workflow examples literally', async t => {
  const { root } = await projectFixture(t)
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { renderContextSections } = require('@deepseek-ai/dsh-system-prompt')
  const sample = 'Keep {{task_name}}, {{not-a-variable}} and {{model}} literal.'
  await writeFile(join(root, '.trellis/workflow.md'), `[workflow-state:planning]\n${sample}\n[/workflow-state:planning]\n`)
  const harness = makeHarnessContext()
  await apply(harness.ctx, {})
  const agent = makeAgent({ cwd: root })
  await harness.listeners.get('agent/pre-step')({ agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  const [entry] = harness.promptContexts
  const sections = renderContextSections({ contexts: [{ ...entry, text: entry.text({ agent }) }], variables: { model: 'substituted' } })
  assert.equal(sections[0].text, renderBreadcrumb('sample-task', 'planning', sample))
})

// Only the filesystem fixture and activation sink are local. The tools service,
// registry, step capture and spawn capability object come from the installed DSH.
async function runtimeFixture(t) {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { Context } = require('@deepseek-ai/cordis')
  const { ToolsService } = require('@deepseek-ai/dsh-tools')
  const { NativeToolRegistry, ToolStep } = require('@deepseek-ai/dsh-tools/pipeline')
  const spawn = require('@deepseek-ai/dsh-subagent-spawn-in-process')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const providers = new Map(), activations = []
  const subagents = {
    registerProvider: provider => providers.set(provider.name, provider),
    getProvider: name => providers.get(name),
    startActivation: async request => { activations.push(request); return { name: 'mock-child' } },
  }
  spawn.apply({ subagents }, { providerName: 'spawn' })
  for (const [key, value] of Object.entries({ systemPrompt: { tools() {}, context: () => () => {} }, subagents })) {
    ctx.provide(key)
    ctx.set(key, value)
  }
  await ctx.plugin(ToolsService)
  ctx.tools.setRoot(new NativeToolRegistry())
  const fiber = ctx.plugin({ name: 'trellis-workflow-state', apply })
  await fiber
  const capture = agent => ToolStep.capture(ctx.tools, agent)
  const preStep = (payload, next) => ctx.waterfall('agent/pre-step', payload, next)
  return { tools: ctx.tools, capture, unload: () => fiber.dispose(), providers, activations, preStep }
}

test('DSH scoped visibility is correct at first capture, independent per Agent, and removed on unload', async t => {
  const { root } = await projectFixture(t)
  const { capture, tools, providers, activations, unload } = await runtimeFixture(t)
  const agent = makeAgent({ cwd: root })
  agent.session.seq = 1
  const other = makeAgent({ cwd: root, id: 'no-task' })
  const child = makeAgent({ cwd: root, origin: 'subagent' })
  const [tool] = capture(agent).declarations
  assert.equal(tool.name, 'trellis_dispatch')
  assert.equal(tools.get(tool.name, agent), tool)
  assert.equal(capture(agent).declares(tool), true)
  for (const inactive of [child, other, makeAgent({ cwd: join(root, 'missing') })]) {
    assert.deepEqual(capture(inactive).declarations, [])
    assert.equal(tools.get(tool.name, inactive), undefined)
  }
  const provider = providers.get('spawn')
  assert.equal(provider.continuable, true)
  providers.delete('spawn')
  assert.deepEqual(capture(agent).declarations, [])
  providers.set('spawn', { name: 'spawn', start() {} })
  assert.equal(tools.get(tool.name, agent), undefined)
  providers.set('spawn', provider)
  const args = { role: 'check', prompt: 'Check', description: 'Review' }
  const exec = { agent, signal: new AbortController().signal }
  await assert.rejects(tool.execute(args, { ...exec, agent: child }), /one level/)
  const pointer = join(root, '.trellis/.runtime/sessions/dsh_parent-session.json')
  await writeFile(pointer, '{}')
  await assert.rejects(tool.execute(args, exec), /active task/)
  agent.session.seq++
  assert.deepEqual(capture(agent).declarations, [])
  await writeFile(pointer, JSON.stringify({ current_task: '.trellis/tasks/sample-task' }))
  agent.session.seq++
  assert.equal(tools.get(tool.name, agent), tool)
  await unload()
  assert.deepEqual(capture(agent).declarations, [])
  await assert.rejects(tool.execute(args, exec), /no longer available/)
  assert.equal(activations.length, 0)
})

test('DSH scoped lookup rejects broken, oversized and escaped task references before declaration', async t => {
  const { root, taskPath } = await projectFixture(t)
  const { taskPath: external } = await projectFixture(t)
  const { capture } = await runtimeFixture(t)
  const parent = makeAgent({ cwd: root })
  const record = join(taskPath, 'task.json')
  for (const value of ['bad JSON', '{}', JSON.stringify({ status: 'planning', padding: 'x'.repeat(65536) })]) {
    await writeFile(record, value)
    assert.deepEqual(capture(parent).declarations, [])
  }
  await rm(record)
  await symlink(join(external, 'task.json'), record)
  assert.deepEqual(capture(parent).declarations, [])
  await writeFile(join(root, '.trellis/.runtime/sessions/dsh_parent-session.json'), JSON.stringify({ current_task: external }))
  assert.deepEqual(capture(parent).declarations, [])
})

test('current spawn and parent relay produce exactly one brief, without trusting later messages or other senders', async t => {
  const { root, taskPath } = await projectFixture(t)
  const { capture, preStep, activations } = await runtimeFixture(t)
  const { createUserMessage } = await loadDshApis()
  const agent = makeAgent({ cwd: root })
  const signal = new AbortController().signal
  const [tool] = capture(agent).declarations
  await tool.execute({ role: 'implement', prompt: 'Make a change', description: 'Test' }, { agent, signal })
  assert.equal(activations.length, 1)
  const request = activations[0]
  const child = () => makeAgent({ cwd: root, id: 'child', origin: 'subagent', parentSession: agent.session.id })
  const source = { kind: 'agent-message', form: 'relay', senderSessionId: agent.session.id }
  // Mirrors dsh-subagent's createAgentMessage followed by withResultDeliveryGuidance.
  const content = [{ type: 'text', text: 'Agent lead sent a message: ' }, ...request.prompt, { type: 'text', text: 'Delivery guidance.' }]
  const relay = createUserMessage({ source, content })
  const send = async (agent, messages, turn = 1, step = 1) => (await preStep({ agent, messages, turn, step, signal }, async () => ({ kind: 'enter', messages }))).messages
  const recipient = child()
  const delivered = await send(recipient, [relay])
  assert.equal(delivered.length, 2)
  assert.equal(delivered[1].source.kind, 'trellis-role-briefing')
  assert.match(delivered[1].content[0].text, /Implementation rules/)
  assert.ok(delivered[1].content[0].text.includes(`Active task: ${taskPath}`))
  assert.equal((await send(recipient, [relay])).length, 1)
  assert.equal((await send(child(), [relay], 1, 2)).length, 1)
  assert.equal((await send(child(), [relay], 2, 1)).length, 1)
  for (const messages of [
    [textMessage(request.prompt[0].text)],
    [createUserMessage({ source: { ...source, senderSessionId: 'other' }, content })],
    [createUserMessage({ source, content: [content[0], { type: 'text', text: 'trellis-role: check\nNo task binding.' }] })],
    [createUserMessage({ source, content: [{ type: 'text', text: 'quoted example' }, ...request.prompt] })],
    [textMessage('ordinary task'), relay],
    [textMessage(request.prompt[0].text, { kind: 'tool-context' })],
  ]) assert.equal(await send(child(), messages), messages)
})
