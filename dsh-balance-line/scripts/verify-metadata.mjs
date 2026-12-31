import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ROOT, SEMVER, npm, packageJson, publishedFiles, readJson, verifyIcon } from './verify-support.mjs'

const manifest = packageJson()
const lock = readJson(path.join(ROOT, 'package-lock.json'))
assert.match(manifest.version, SEMVER, 'package version must be SemVer')
assert.notEqual(manifest.private, true, 'public plugin package must not declare private: true')
assert.equal(manifest.name, 'dsh-balance-line', 'package name must be dsh-balance-line')
assert.equal(lock.name, manifest.name, 'lockfile name differs')
assert.equal(lock.version, manifest.version, 'lockfile root version differs')
assert.equal(lock.packages?.['']?.name, manifest.name, 'lockfile package name differs')
assert.equal(lock.packages?.['']?.version, manifest.version, 'lockfile package version differs')
for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'engines']) {
  assert.deepEqual(lock.packages[''][field] ?? {}, manifest[field] ?? {}, `lockfile ${field} differs`)
}
assert.equal(manifest.engines?.dsh, '^0.4.0-rc.1', 'engines.dsh must declare ^0.4.0-rc.1')
assert.equal(manifest.engines?.node, '>=20', 'runtime node engine contract must stay >=20')
assert.match(manifest.packageManager ?? '', /^npm@\d+\.\d+\.\d+$/, 'packageManager must pin npm')
assert.equal(manifest.packageManager, 'npm@11.17.0', 'packageManager must pin npm@11.17.0')
const npmVersion = manifest.packageManager.slice(4)
assert.equal(npm(['--version']).trim(), npmVersion, `use pinned ${manifest.packageManager}`)

const nodeVersion = readFileSync(path.join(ROOT, '.node-version'), 'utf8').trim()
assert.match(nodeVersion, /^24\.\d+\.\d+$/, 'canonical Node must pin a Node 24 release')
assert.ok(Number(nodeVersion.split('.')[1]) >= 11, 'canonical Node must satisfy >=24.11')
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
assert.ok(nodeMajor > 24 || (nodeMajor === 24 && nodeMinor >= 11), 'development requires Node >=24.11')

for (const lifecycle of ['prepare', 'prepack', 'install', 'postinstall']) {
  assert.equal(manifest.scripts?.[lifecycle], undefined, `${lifecycle} would change the prebuilt installation contract`)
}

assert.equal(manifest.repository?.url, 'git+https://github.com/enenlhh/dsh-plugins.git', 'repository must point at enenlhh/dsh-plugins')
assert.equal(manifest.repository?.directory, 'dsh-balance-line', 'repository.directory must name the monorepo subdirectory')
assert.ok(!String(manifest.homepage ?? '').includes('takboo/') && !String(manifest.bugs?.url ?? '').includes('takboo/'), 'homepage/bugs must not point at upstream')

publishedFiles(manifest)
verifyIcon(manifest, file => readFileSync(path.join(ROOT, file)))
for (const language of ['en', 'zh']) {
  const file = `locale/${language}.json`
  assert.equal(manifest.exports?.[`./${file}`], `./${file}`, `display metadata export missing: ${language}`)
  const meta = readJson(path.join(ROOT, file)).meta
  for (const key of ['title', 'description']) assert.ok(typeof meta?.[key] === 'string' && meta[key].trim(), `display metadata ${language}.${key} must be non-empty`)
  assert.doesNotMatch(meta.description, /本地分支|Local branch/i, `display metadata ${language} must not say local branch`)
  if (language === 'en') assert.equal(meta.description, manifest.description, 'npm and English display descriptions differ')
}
assert.equal(manifest.dsh?.client?.platform, 'web')
assert.ok(!manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-settings-controller'), 'host-only controller must not be in dsh.client.inject')
console.log(`Metadata verified: ${manifest.name}@${manifest.version}; canonical Node ${nodeVersion}; ${manifest.packageManager}`)
