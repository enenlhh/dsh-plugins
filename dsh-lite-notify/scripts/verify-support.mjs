import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function packageJson() {
  return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Expand the manifest's `files` entries into the concrete published paths. */
export function publishedFiles(manifest) {
  const files = []
  for (const entry of manifest.files ?? []) {
    const resolved = path.join(ROOT, entry)
    const stats = statSync(resolved)
    if (stats.isDirectory()) {
      const walk = dir => {
        for (const name of readdirSync(dir)) {
          const child = path.join(dir, name)
          if (statSync(child).isDirectory()) walk(child)
          else files.push(path.relative(ROOT, child).split(path.sep).join('/'))
        }
      }
      walk(resolved)
    } else {
      files.push(entry.split(path.sep).join('/'))
    }
  }
  return files.sort()
}

export function command(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', ...options })
  assert.equal(result.status, 0, `${file} ${args.join(' ')} failed:\n${result.stderr ?? result.stdout ?? ''}`)
  return result.stdout ?? ''
}

export function npm(args, options = {}) {
  return command(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, options)
}

export function verifyIcon(manifest, read) {
  const target = manifest.exports?.['./icon']
  assert.equal(target, './icon.svg', 'the icon export must point at ./icon.svg')
  const source = read(target.slice(2))
  assert.match(source, /^<svg\b/, 'icon.svg must be an inline SVG document')
  assert.match(source, /viewBox=/, 'icon.svg must declare a viewBox')
  assert.ok(source.length <= 100 * 1024, 'icon.svg must stay small')
}
