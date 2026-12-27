import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

// Load shipped modules, not a live DSH profile or its credential provider.
const install = process.env.DSH_INSTALL_DIR
const options = { skip: !install && 'Requires the DSH runtime', timeout: 5000 }

async function fixture(t) {
  const require = createRequire(join(install, 'package.json'))
  const { Context } = require('@deepseek-ai/cordis')
  const { McpClientHost } = require('@deepseek-ai/dsh-mcp-client')
  const { parse } = require('yaml')
  const patch = parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'))
  assert.equal(patch.length, 1)
  assert.equal(patch[0].insert.length, 1)
  const [entry] = patch[0].insert
  assert.equal(entry.id, 'mastergo-mcp')
  assert.equal(entry.name, '@deepseek-ai/dsh-mcp-client')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const lookups = []
  ctx.provide('tools')
  ctx.set('tools', { register() { assert.fail('Unexpected tool registration') } })
  ctx.provide('credentials')
  ctx.set('credentials', { async resolve(ref) { lookups.push(ref); return undefined } })
  const host = new McpClientHost(ctx)
  const config = host.validate(entry.config, [entry.id])
  assert.equal(config.transport, 'stdio')
  assert.equal(config.expandTemplates, true)
  assert.equal(config.env.MG_MCP_TOKEN, '${credential:MG_MCP_TOKEN}')
  return { ctx, host, config, lookups }
}

test('the MasterGo patch validates against DSH without resolving a token', options, async t => {
  const { config, lookups } = await fixture(t)
  assert.equal(config.serverName, 'mastergo')
  assert.equal(config.toolLoading, 'eager')
  assert.equal(config.command, 'npx')
  assert.deepEqual(config.args, ['-y', '@mastergo/magic-mcp@0.2.26', '--no-prefix'])
  assert.equal(config.env.API_BASE_URL, 'https://mastergo.com')
  assert.equal(config.failOnStartupError, false)
  assert.equal(config.maxInstructionBytes, 65536)
  assert.equal(config.startupTimeoutMs, 120000)
  assert.equal(config.toolCallTimeoutMs, 180000)
  assert.deepEqual(lookups, [])
})

test('a missing token keeps the MCP client waiting and listening for credential changes', options, async t => {
  const { ctx, host, config, lookups } = await fixture(t)
  // Never pass npx to a transport, even if the client's credential behavior changes.
  const instance = host.mount({ ...config, command: '/__mastergo_test_no_executable__', args: [] })
  try {
    const status = await instance.ready
    assert.equal(status.current().state, 'waiting-credentials')
    assert.deepEqual(lookups, ['MG_MCP_TOKEN'])
    ctx.emit('credentials/reference-updated', 'UNRELATED_REF')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(lookups.length, 1)
    ctx.emit('credentials/reference-updated', 'MG_MCP_TOKEN')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(lookups, ['MG_MCP_TOKEN', 'MG_MCP_TOKEN'])
    assert.equal(status.current().state, 'waiting-credentials')
  } finally {
    await instance.dispose()
  }
})
