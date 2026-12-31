import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, command, packageJson, publishedFiles } from './verify-support.mjs'

const manifest = packageJson()
const expected = publishedFiles(manifest)
for (const file of expected) {
  assert.ok(lstatSync(path.join(ROOT, file)).isFile(), `required published file is missing or not regular: ${file}`)
}
const expectedLib = [...expected].filter(file => file.startsWith('lib/')).sort()
const actualLib = []
function walk(dir) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const file = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) walk(file)
    else {
      assert.ok(entry.isFile(), `lib contains a non-regular file: ${file}`)
      actualLib.push(file)
    }
  }
}
walk('lib')
assert.deepEqual(actualLib.sort(), expectedLib, 'lib contains undeclared files')
assert.deepEqual(expectedLib, ['lib/client.js', 'lib/index.js', 'lib/typert.js'], 'expected three prebuilt entry bundles')

// Resolve the local tsdown CLI entry without spawning npx or touching the network.
function tsdownCli() {
  let dir = path.dirname(fileURLToPath(import.meta.resolve('tsdown')))
  for (;;) {
    const manifestPath = path.join(dir, 'package.json')
    try {
      const candidate = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (candidate.name === 'tsdown') {
        const bin = typeof candidate.bin === 'string' ? candidate.bin : candidate.bin?.tsdown
        assert.ok(typeof bin === 'string', 'tsdown package manifest has no bin entry')
        return path.resolve(dir, bin)
      }
    } catch { /* keep walking up */ }
    const parent = path.dirname(dir)
    if (parent === dir) throw new Error('tsdown package.json not found')
    dir = parent
  }
}

// Build into a fresh temporary directory and compare against committed lib/ byte-for-byte.
// Never rebuild lib/ in place here and never use `git diff HEAD`, which only compares
// working tree against HEAD and hides source changes that were never rebuilt.
const tempRoot = mkdtempSync(path.join(tmpdir(), 'dsh-balance-line-verify-'))
try {
  const outDir = path.join(tempRoot, 'lib')
  command(process.execPath, [
    tsdownCli(),
    '--config', path.join(ROOT, 'tsdown.config.ts'),
    '--out-dir', outDir,
    '--no-clean',
    '--fail-on-warn',
    '--logLevel', 'silent',
  ])

  const builtFiles = readdirSync(outDir).map(name => `lib/${name}`).sort()
  assert.deepEqual(builtFiles, expectedLib, 'temporary build produced an unexpected file set')

  for (const file of expectedLib) {
    const committed = readFileSync(path.join(ROOT, file))
    const rebuilt = readFileSync(path.join(outDir, path.basename(file)))
    assert.ok(
      committed.equals(rebuilt),
      `${file} differs from a fresh build of src/; run \`npm run build\` and commit updated lib/ with the source change`,
    )
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`Prebuilt artifacts verified against fresh src/ build (${expectedLib.length} bundles).`)
