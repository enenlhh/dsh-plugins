import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'

/**
 * Guards the *shipped* artifacts. The bundles are committed because
 * `dsh plugin add github:...` installs straight from the repository with no
 * build step, so a broken or mis-wrapped bundle would ship silently.
 *
 * Run `npm run build` first. Missing committed delivery artifacts are a hard
 * failure: a checkout with absent bundles must never look like passing tests.
 */
const CLIENT = new URL('../../lib/client.js', import.meta.url)
const HOST = new URL('../../lib/index.js', import.meta.url)
const TYPERT = new URL('../../lib/typert.js', import.meta.url)
const PACKAGE = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  name: string
  main?: string
  exports?: Record<string, unknown>
  dependencies?: Record<string, string>
  dsh?: { bundle?: { patch?: string }; client?: { platform?: string; inject?: string[]; immediately?: boolean } }
}

/** Exactly the modules the shell's require table provides. */
const ALLOWED_CLIENT_REQUIRES = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
])

function requireBuilt(): void {
  for (const file of [CLIENT, HOST, TYPERT]) {
    assert.ok(existsSync(file), `required delivery artifact is missing: ${file.pathname}; run npm run build`)
  }
}

test('the browser bundle is wrapped in the module-loader envelope', () => {
  requireBuilt()
  const code = readFileSync(CLIENT, 'utf8')
  assert.match(code, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(code, new RegExp(`id: "${PACKAGE.name}"`))
  assert.match(code, /factory: \(require\) => \{/)
  // The bundler reformats the footer, so match its shape rather than its bytes.
  assert.match(code, /return module\.exports;\s*\}\s*\}\);\s*$/)
})

test('the browser bundle requires nothing outside the shell module table', () => {
  requireBuilt()
  const code = readFileSync(CLIENT, 'utf8')
  const requires = [...code.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]!)
  assert.ok(requires.length > 0, 'expected the bundle to require react at least')
  for (const specifier of requires) {
    assert.ok(ALLOWED_CLIENT_REQUIRES.has(specifier), `unexpected client require: ${specifier}`)
  }
  assert.doesNotMatch(code, /from\s*["']node:/, 'the browser bundle must not reference node builtins')
  assert.doesNotMatch(
    code,
    /["']@deepseek-ai\/dsh-client(?:-[^"']*)?(?:\/[^"']*)?["']/,
    'the shipped client must not import, require, or dynamically load Harness Client packages',
  )
})

test('client source cannot hide Harness runtime imports by bundling them inline', () => {
  const root = new URL('../../src/client/', import.meta.url)
  const forbidden = /^@deepseek-ai\/dsh-client(?:-|\/|$)/
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(path => /\.tsx?$/.test(path))) {
    const source = ts.createSourceFile(file, readFileSync(new URL(file, root), 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const typeOnly = ts.isImportDeclaration(node)
          ? node.importClause?.isTypeOnly || (node.importClause?.name === undefined && node.importClause?.namedBindings !== undefined
            && ts.isNamedImports(node.importClause.namedBindings) && node.importClause.namedBindings.elements.length > 0
            && node.importClause.namedBindings.elements.every(item => item.isTypeOnly))
          : node.isTypeOnly
        if (!typeOnly && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
          assert.ok(!forbidden.test(node.moduleSpecifier.text), `${file} imports a Harness Client runtime package`)
        }
      }
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        const argument = node.arguments[0]
        if (argument !== undefined && ts.isStringLiteral(argument)) {
          assert.ok(!forbidden.test(argument.text), `${file} loads a Harness Client runtime package`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
})

test('the host bundle is ESM exporting the cordis entry point', () => {
  requireBuilt()
  const code = readFileSync(HOST, 'utf8')
  assert.match(code, /export \{[^}]*\bapply\b[^}]*\}/)
  // The Config schema is what makes the platform serve the settings namespace.
  assert.match(code, /export \{[^}]*\bConfig\b[^}]*\}/)
  assert.match(code, /from "@deepseek-ai\/schemastery"/, 'schemastery must stay external')
  assert.doesNotMatch(code, /require\(/, 'the host bundle should be ESM')
})

test('the typert bundle exports the named manifest and keeps zod external', () => {
  requireBuilt()
  const code = readFileSync(TYPERT, 'utf8')
  assert.match(code, /export \{[^}]*TYPERT[^}]*\}/)
  assert.match(code, /from "zod"/)
  assert.match(PACKAGE.dependencies?.zod ?? '', /^4\.\d+\.\d+$/, 'the host codecs need a pinned zod v4 as a real dependency')
})

test('the client contribution mirrors the host typert manifest', async () => {
  requireBuilt()
  const host = await import(TYPERT.href)
  const client = await import('../../src/client/contribution.ts')
  const manifest = host.TYPERT as {
    package: string
    invocations: ReadonlyArray<{ id: string; service: string; namespace: string; method: string
      parameters: ReadonlyArray<{ wire: string; codec: { typeSymbol: string } }>
      result: { typeSymbol: string } }>
  }
  const contribution = client.CONTRIBUTION as {
    package: string
    descriptors: ReadonlyArray<{ id: string; service: string; namespace: string; method: string
      parameters: ReadonlyArray<{ wire: string; codec: { typeSymbol: string } }>
      result: { typeSymbol: string } }>
  }
  assert.equal(contribution.package, manifest.package)
  assert.equal(contribution.descriptors.length, manifest.invocations.length)
  // Order-independent: match by endpoint id so descriptor order never matters.
  const invocationsById = new Map(manifest.invocations.map(invocation => [invocation.id, invocation]))
  for (const descriptor of contribution.descriptors) {
    const invocation = invocationsById.get(descriptor.id)
    assert.ok(invocation, `no host invocation matches ${descriptor.id}`)
    assert.equal(descriptor.service, invocation.service)
    assert.equal(descriptor.namespace, invocation.namespace)
    assert.equal(descriptor.method, invocation.method)
    assert.deepEqual(descriptor.parameters.map(p => [p.wire, p.codec.typeSymbol]),
      invocation.parameters.map(p => [p.wire, p.codec.typeSymbol]))
    assert.equal(descriptor.result.typeSymbol, invocation.result.typeSymbol)
    assert.ok(descriptor.result.typeSymbol.startsWith(`${manifest.package}#`), 'result typeSymbol must match the host face')
  }
  assert.equal(contribution.descriptors.length, manifest.invocations.length)
})

test('every declared export and manifest path exists once built', () => {
  requireBuilt()
  for (const [key, value] of Object.entries(PACKAGE.exports ?? {})) {
    const target = typeof value === 'string' ? value : (value as { default?: string }).default
    assert.ok(target !== undefined, `export ${key} has no default target`)
    assert.ok(existsSync(new URL(`../../${target}`, import.meta.url)), `export ${key} points at a missing file: ${target}`)
  }
  assert.equal(PACKAGE.main, 'lib/index.js')
  assert.ok(existsSync(new URL(`../../${PACKAGE.dsh?.bundle?.patch ?? ''}`, import.meta.url)))
  assert.equal(PACKAGE.dsh?.client?.platform, 'web')
  assert.equal(PACKAGE.dsh?.client?.immediately, true)
})
