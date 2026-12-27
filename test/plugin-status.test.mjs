import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../', import.meta.url)
// Changing an npm publication boundary requires a deliberate review, not just
// matching edits to a manifest and the human-readable inventory.
const publicPackages = new Map([['request-meter', '@relaxcoder/dsh-request-meter']])

test('plugin inventory matches all bundle manifests and publication policy', async () => {
  const inventory = await readFile(new URL('PLUGIN_STATUS.md', root), 'utf8')
  const table = inventory.split('## 发布与使用策略')[1]?.split('\n## ')[0]
  assert.ok(table, 'missing publication table')
  const rows = new Map()
  for (const line of table.split(/\r?\n/).filter(line => line.startsWith('| `'))) {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim().replace(/^`|`$/g, ''))
    assert.equal(cells.length, 9, line)
    const [dir, name, version, isPrivate, channel, npm, market, mode, risk] = cells
    assert.ok(!rows.has(dir), `duplicate row: ${dir}`)
    assert.ok(['是', '否'].includes(npm) && ['是', '否'].includes(market), dir)
    assert.ok(['常开', '按需', '关闭'].includes(mode) && risk.length > 0, dir)
    rows.set(dir, { name, version, isPrivate, channel })
  }
  const bundles = new Map()
  for (const dir of await readdir(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('.') || dir.name === 'node_modules') continue
    let raw
    try { raw = await readFile(new URL(`${dir.name}/package.json`, root), 'utf8') }
    catch (error) { if (error.code === 'ENOENT') continue; throw error }
    const pkg = JSON.parse(raw)
    if (!pkg.dsh?.bundle) continue
    const publishable = publicPackages.has(dir.name)
    if (publishable) assert.equal(pkg.name, publicPackages.get(dir.name))
    assert.equal(pkg.private ?? false, !publishable, `${dir.name}: unexpected npm visibility`)
    bundles.set(dir.name, {
      name: pkg.name, version: pkg.version, isPrivate: publishable ? '否' : '是',
      channel: publishable ? 'GitHub + npm' : '仅 GitHub',
    })
  }
  assert.deepEqual(rows, bundles)
  for (const dir of publicPackages.keys()) assert.ok(bundles.has(dir), `missing public package: ${dir}`)
})
