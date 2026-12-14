import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import test from 'node:test'

// Prefer package dependencies. Desktop tests can borrow the installed Schema
// through Electron's read-only ASAR-aware require without installing anything.
const require = createRequire(import.meta.url)
try {
  require.resolve('@deepseek-ai/schemastery')
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || !process.env.DSH_INSTALL_DIR) throw error
  const installedRequire = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`)
  const schemaPath = installedRequire.resolve('@deepseek-ai/schemastery')
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@deepseek-ai/schemastery') {
        return { url: 'request-meter-test:schema', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'request-meter-test:schema') {
        return {
          format: 'module', shortCircuit: true,
          source: "import { createRequire } from 'node:module'; export default createRequire(" + JSON.stringify(schemaPath) + ' )(' + JSON.stringify(schemaPath) + ');',
        }
      }
      return nextLoad(url, context)
    },
  })
}

const { Config, apply } = await import('../index.js')

function fixture({ raw = {}, missingSettings = false, missingTools = false, missingEntry = false, rejection } = {}) {
  const config = Config(raw)
  const state = { raw: structuredClone(raw), position: config.position.get(), revision: 3 }
  // A stable reference models Loader's in-place volatile updates.
  config.position = { get: () => state.position }
  const registrations = []
  const policies = []
  const mutations = []
  const disposers = []
  let registered = true
  let policyActive = true
  const settings = {
    configure(presentation, owner) {
      policies.push({ presentation, owner })
      return () => { policyActive = false }
    },
    describe(options) {
      assert.deepEqual(options, { redactSecrets: true })
      return [{ ns: 'request-meter', revision: state.revision }]
    },
    async mutate(ns, ops, expectedRevision) {
      mutations.push({ ns, ops, expectedRevision })
      if (rejection) throw rejection
      assert.equal(ns, 'request-meter')
      if (expectedRevision !== undefined && expectedRevision !== state.revision) {
        throw Object.assign(new Error('settings changed since it was read'), { code: 'SETTINGS_CONFLICT' })
      }
      const position = ops[0].value
      Config({ ...state.raw, position })
      state.raw = { ...state.raw, position }
      state.position = position
      state.revision += 1
    },
  }
  const tools = {
    register(definition) {
      registrations.push(definition)
      return () => { registered = false }
    },
  }
  const services = {
    ...(!missingTools ? { tools } : {}),
    ...(!missingSettings ? { settings } : {}),
  }
  const ctx = {
    fiber: { ...(!missingEntry ? { entry: { id: 'include:request-meter', options: { id: 'request-meter' } } } : {}) },
    get: (name) => services[name],
    inject(names, callback) {
      if (names.every(name => services[name] !== undefined)) callback({
        ...services,
        effect(factory) { disposers.push(factory()) },
      })
    },
  }
  apply(ctx, config)
  assert.equal(registrations.length, missingTools ? 0 : 1)
  const tool = registrations[0]
  return {
    tool, state, config, policies, mutations, ctx,
    execute: (args, signal = new AbortController().signal) => tool.execute(args, { signal }),
    dispose() { for (const dispose of disposers.reverse()) dispose() },
    isRegistered: () => registered,
    isPolicyActive: () => policyActive,
  }
}

test('position is a top-level volatile enum with the composer default', () => {
  assert.equal(Config({}).position.get(), 'composer')
  assert.equal(Config({ position: 'header' }).position.get(), 'header')
  assert.equal(Config.dict.position.meta.volatile, true)
  assert.equal(Config.dict.position.meta.default, 'composer')
  for (const position of ['both', 'footer', true, 0, {}]) {
    assert.throws(() => Config({ position }))
  }
  assert.deepEqual(Config({ other: { preserved: true } }).other, { preserved: true })
})

test('get exposes the live value and revision without writing', async () => {
  const f = fixture()
  assert.deepEqual(await f.execute({ action: 'get' }), { position: 'composer', configurationAvailable: true, revision: 3 })
  f.state.position = 'header'
  assert.equal((await f.execute({ action: 'get' })).position, 'header')
  assert.equal(f.mutations.length, 0)
})

test('get ignores materialized write-only fields without mutating configuration', async () => {
  const f = fixture()
  assert.deepEqual(await f.execute({ action: 'get', position: 'header', expectedRevision: 0 }), {
    position: 'composer', configurationAvailable: true, revision: 3,
  })
  assert.equal(f.mutations.length, 0)
  assert.equal(f.state.position, 'composer')
})

test('set uses the same Settings path operation as ConfigForms and preserves other config', async () => {
  const f = fixture({ raw: { other: { secret: 'untouched' } } })
  const ref = f.config.position
  assert.deepEqual(await f.execute({ action: 'set', position: 'header', expectedRevision: 3 }), {
    position: 'header', configurationAvailable: true, revision: 4,
  })
  assert.deepEqual(f.mutations, [{
    ns: 'request-meter', ops: [{ op: 'set', path: ['position'], value: 'header' }], expectedRevision: 3,
  }])
  assert.deepEqual(f.state.raw, { other: { secret: 'untouched' }, position: 'header' })
  assert.equal(f.config.position, ref)
  assert.equal(ref.get(), 'header')
  await f.execute({ action: 'set', position: 'composer' })
  assert.equal(ref.get(), 'composer')
})

test('invalid action, missing position, and invalid revisions never write', async () => {
  const f = fixture()
  for (const args of [
    { action: 'toggle' },
    { action: 'set' },
    { action: 'set', position: 'both' },
    { action: 'set', position: 'header', expectedRevision: -1 },
    { action: 'set', position: 'header', expectedRevision: 0.5 },
    { action: 'set', position: 'header', expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
  ]) await assert.rejects(f.execute(args), TypeError)
  assert.equal(f.mutations.length, 0)
})

test('missing Settings or profile entry leaves reads available and refuses saves explicitly', async () => {
  for (const options of [{ missingSettings: true }, { missingEntry: true }]) {
    const f = fixture(options)
    assert.deepEqual(await f.execute({ action: 'get' }), { position: 'composer', configurationAvailable: false })
    await assert.rejects(f.execute({ action: 'set', position: 'header' }), /cannot be saved/)
    assert.equal(f.mutations.length, 0)
  }
})

test('Settings persistence and conflict failures propagate without changing the reading', async () => {
  const reason = new Error('higher-priority layer overrides this value')
  const f = fixture({ rejection: reason })
  // Being served is not a promise that the profile will accept a write.
  assert.equal((await f.execute({ action: 'get' })).configurationAvailable, true)
  await assert.rejects(f.execute({ action: 'set', position: 'header' }), error => error === reason)
  assert.equal(f.state.position, 'composer')
  const stale = fixture()
  await assert.rejects(stale.execute({ action: 'set', position: 'header', expectedRevision: 2 }),
    error => error.code === 'SETTINGS_CONFLICT')
  assert.equal(stale.state.position, 'composer')
})

test('cancellation refuses a save before it reaches Settings', async () => {
  const f = fixture()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(f.execute({ action: 'set', position: 'header' }, controller.signal), { name: 'AbortError' })
  assert.equal(f.mutations.length, 0)
})

test('tool contract and Settings presentation registrations are effect-owned', () => {
  const f = fixture()
  assert.equal(f.tool.name, 'request_meter_position')
  assert.deepEqual(f.tool.parameters.required, ['action'])
  assert.deepEqual(f.tool.output.schema.required, ['position', 'configurationAvailable'])
  assert.deepEqual(f.tool.output.render({}, { position: 'header', configurationAvailable: true }),
    [{ type: 'text', text: '{"position":"header","configurationAvailable":true}' }])
  assert.equal(f.tool.host, 'independent')
  assert.equal(f.tool.isConcurrencySafe({ action: 'get' }), true)
  assert.equal(f.tool.isConcurrencySafe({ action: 'set' }), false)
  assert.deepEqual(f.policies, [{ presentation: { auto: false }, owner: f.ctx.fiber }])
  f.dispose()
  assert.equal(f.isRegistered(), false)
  assert.equal(f.isPolicyActive(), false)
})

test('missing optional Settings and Tools do not prevent apply or configuration reads', () => {
  const f = fixture({ raw: { position: 'header' }, missingSettings: true, missingTools: true })
  assert.equal(f.config.position.get(), 'header')
  assert.equal(f.tool, undefined)
  assert.deepEqual(f.policies, [])
  f.dispose()
})

test('installed Cordis keeps the real Host fiber active without optional Settings and Tools', {
  skip: !process.env.DSH_INSTALL_DIR,
}, async () => {
  const installedRequire = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`)
  const { Context } = installedRequire('@deepseek-ai/cordis')
  const ctx = new Context()
  try {
    const fiber = await ctx.plugin({ Config, apply }, { position: 'header' })
    assert.equal(fiber.state, 2) // Cordis FiberState.ACTIVE.
    assert.equal(fiber.effectiveConfig.position.get(), 'header')
    assert.equal(ctx.get('settings'), undefined)
    assert.equal(ctx.get('tools'), undefined)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('installed Host recognizes and updates references from the local Schema dependency in place', {
  skip: !process.env.DSH_INSTALL_DIR,
}, () => {
  const installedRequire = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`)
  const { volatileEntries, updateVolatile } = installedRequire('@deepseek-ai/cosmokit')
  const config = Config({ other: { preserved: true } })
  const original = config.position
  const entries = volatileEntries(config)
  assert.deepEqual(entries.map(({ path }) => path), [['position']])
  assert.equal(entries[0].ref, original)
  for (const position of ['header', 'composer', 'header']) {
    updateVolatile(original, Config({ position }).position)
    assert.equal(config.position, original)
    assert.equal(config.position.get(), position)
    assert.deepEqual(config.other, { preserved: true })
  }
  assert.throws(() => Config({ position: 'both' }))
  assert.equal(original.get(), 'header')
})
