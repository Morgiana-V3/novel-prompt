import { assertIpcDocumentation } from './contract-catalog.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'

assertIpcDocumentation()

// Check declarations as well as the independent live registration check in assertMcpCatalog.
const root = new URL('../', import.meta.url)
const declarations = []
function collect(node, file) {
  if (
    ts.isObjectLiteralExpression(node) &&
    node.properties.some((p) => p.name?.getText() === 'inputSchema')
  ) {
    const name = node.properties.find((p) => p.name?.getText() === 'name')
    if (name && ts.isPropertyAssignment(name) && ts.isStringLiteral(name.initializer)) {
      declarations.push([name.initializer.text, file])
    }
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.getText() === 'tool' &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    declarations.push([node.arguments[0].text, file])
  }
  if (
    file.endsWith('/tags.ts') &&
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'map'
  ) {
    let list = node.expression.expression
    while (ts.isParenthesizedExpression(list) || ts.isAsExpression(list)) {
      list = list.expression
    }
    assert.ok(ts.isArrayLiteralExpression(list), 'Expected literal MCP tag registrations')
    for (const name of list.elements) {
      assert.ok(ts.isStringLiteral(name))
      declarations.push([name.text, file])
    }
  }
  ts.forEachChild(node, (child) => collect(child, file))
}
const base = 'src/main/adapters/mcp/'
const files = readdirSync(new URL(base + 'tools/', root)).filter((file) => file.endsWith('.ts'))
for (const file of [base + 'server.ts', ...files.map((name) => base + 'tools/' + name)]) {
  const source = readFileSync(new URL(file, root), 'utf8')
  collect(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true), file)
}
const architecture = readFileSync(new URL('docs/architecture.md', root), 'utf8').replaceAll(
  '\r\n',
  '\n',
)
const section = architecture.split('## MCP 工具名称清单\n')[1].split('\n## ')[0]
const documented = section
  .split('\n')
  .filter((line) => line.startsWith('|'))
  .flatMap((line) => {
    const [, names, location] = line.split('|')
    const file = location.match(/`([^`]+)`/)?.[1]
    return [...names.matchAll(/`([^`]+)`/g)].map((match) => [match[1], file])
  })
assert.equal(
  new Set(declarations.map(([name]) => name)).size,
  declarations.length,
  'Duplicate MCP tool',
)
assert.deepEqual(
  declarations.sort(),
  documented.sort(),
  'MCP tool declarations and architecture must agree',
)
console.log(`PASS static MCP catalog (${declarations.length} tools)`)
