import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

// Check the manifests with DSH's own prerelease semantics, without starting plugins.
const install = process.env.DSH_INSTALL_DIR
const withDeletion = ['0.4.0-rc.1', '0.4.0', '0.5.0-alpha.1', '0.10.0']
const zeroSeries = ['0.3.0-rc.1', '0.3.0', '0.3.1', '0.4.0-alpha.1', ...withDeletion]
const future = [...zeroSeries, '1.0.0-alpha.1', '1.0.0', '2.0.0']
const supported = {
  'request-meter': zeroSeries,
  'trellis-workflow-state': zeroSeries,
  'mastergo-mcp': future,
  'session-manager': withDeletion,
}
const versions = ['0.2.2', '0.3.0-alpha.1', ...future]
for (const [name, allowed] of Object.entries(supported)) {
  test(`${name}: DSH version boundaries`, { skip: !install }, () => {
    const require = createRequire(join(install, 'package.json'))
    const { evaluatePluginCompatibility } = require('@deepseek-ai/dsh-app-boot')
    const manifest = JSON.parse(readFileSync(new URL(`../${name}/package.json`, import.meta.url), 'utf8'))
    for (const version of versions) {
      const issue = evaluatePluginCompatibility(manifest, {}, version)
      assert.equal(issue === undefined, allowed.includes(version), `${name} on DSH ${version}`)
    }
  })
}
