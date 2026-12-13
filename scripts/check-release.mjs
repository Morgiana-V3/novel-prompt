// Read-only audit of a Windows build. Never runs the installer or starts a second host.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, gunzipSync } from 'node:zlib'
import { extractFile, listPackage } from '@electron/asar'
import { blake2b } from '@noble/hashes/blake2.js'
import { load } from 'js-yaml'
import { satisfies } from 'semver'

const root = fileURLToPath(new URL('..', import.meta.url))
const metadata = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))
const source = metadata('package.json')
const lock = metadata('package-lock.json')
const output = resolve(process.argv[2] ?? join(root, source.build.directories.output))
const resources = join(output, 'win-unpacked', 'resources')
const archive = join(resources, 'app.asar')
const { version } = source
const installer = `NovelPrompt-Setup-${version}.exe`
const portable = `NovelPrompt-Portable-${version}.exe`
const yaml = (path) => load(readFileSync(path, 'utf8'))
const digest = (data) => createHash('sha256').update(data).digest('hex')

// Both Windows targets embed the same 7z payload between different NSIS wrappers.
// Validate the start and next headers before using their offsets or comparing bytes.
function payloadDigest(data, file) {
  assert.equal(data.toString('ascii', 0, 2), 'MZ', file)
  assert.equal(data.readUInt32LE(data.readUInt32LE(60)), 0x4550, file)
  const signature = Buffer.from('377abcaf271c', 'hex')
  let start = data.indexOf(signature)
  while (start !== -1 && start + 32 <= data.length) {
    if (crc32(data.subarray(start + 12, start + 32)) === data.readUInt32LE(start + 8)) {
      const header = start + 32 + Number(data.readBigUInt64LE(start + 12))
      const end = header + Number(data.readBigUInt64LE(start + 20))
      assert.ok(end <= data.length, `Incomplete 7z payload in ${file}`)
      assert.equal(crc32(data.subarray(header, end)), data.readUInt32LE(start + 28), file)
      return digest(data.subarray(start, end))
    }
    start = data.indexOf(signature, start + 1)
  }
  assert.fail(`Windows x64 7z payload missing in ${file}`)
}

function verifyUpdate() {
  const release = yaml(join(output, 'latest.yml'))
  assert.equal(release.version, version, 'Stale latest.yml')
  assert.equal(release.path, installer)
  const contents = readFileSync(join(output, installer))
  const sha512 = createHash('sha512').update(contents).digest('base64')
  assert.equal(release.sha512, sha512, 'Installer SHA-512')
  assert.deepEqual(release.files, [{ url: installer, sha512, size: contents.length }])
  const compressed = readFileSync(join(output, installer + '.blockmap'))
  const map = JSON.parse(gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 }))
  assert.equal(map.version, '2')
  assert.equal(map.files.length, 1)
  const { offset, checksums, sizes } = map.files[0]
  assert.equal(offset, 0)
  assert.equal(sizes.length, checksums.length)
  let start = 0
  for (const [index, size] of sizes.entries()) {
    assert.ok(Number.isSafeInteger(size) && size > 0 && start + size <= contents.length)
    const block = contents.subarray(start, start + size)
    const actual = Buffer.from(blake2b(block, { dkLen: 18 })).toString('base64')
    assert.equal(actual, checksums[index], `Block map mismatch at byte ${start}`)
    start += size
  }
  assert.equal(start, contents.length)
  const config = yaml(join(resources, 'app-update.yml'))
  for (const [key, value] of Object.entries(source.build.publish[0])) {
    assert.equal(config[key], value, key)
  }
  assert.ok(!config.token, 'Unexpected credentials in updater configuration')
  console.log(`PASS installer SHA-512, ${sizes.length} blocks and update source`)
}

// electron-builder hoists some nested packages. Resolve from each importer, not the lockfile path.
function verifyDependencies() {
  const files = new Set(listPackage(archive).map((p) => p.replaceAll('\\', '/').replace(/^\//, '')))
  const readPackage = (dir) => JSON.parse(extractFile(archive, normalize(dir + 'package.json')))
  const app = readPackage('')
  assert.equal(app.name, source.name)
  assert.equal(app.version, version)
  assert.deepEqual(app.dependencies, source.dependencies)
  const visited = new Set()
  function visit(dir, manifest) {
    if (visited.has(dir)) {
      return
    }
    visited.add(dir)
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
      if (Object.hasOwn(manifest.optionalDependencies ?? {}, name)) {
        continue
      }
      let parent = dir
      let location
      while (true) {
        location = parent + 'node_modules/' + name + '/'
        if (files.has(location + 'package.json')) {
          break
        }
        assert.ok(parent, `Missing ${name} required by ${manifest.name}`)
        parent = parent.slice(0, parent.lastIndexOf('node_modules/'))
      }
      const dependency = readPackage(location)
      assert.ok(satisfies(dependency.version, range), `${location} requires ${range}`)
      visit(location, dependency)
    }
  }
  visit('', app)
  for (const expected of [
    'out/main/index.js',
    'out/main/reverse-worker.js',
    ...['index', 'canvas', 'tags'].flatMap((name) => [
      `out/preload/${name}.js`,
      `out/renderer/${name}.html`,
    ]),
  ]) {
    assert.ok(files.has(expected), expected)
  }
  // These platform-specific libraries are optional in npm, mandatory for our Windows x64 release.
  const native = join(resources, 'app.asar.unpacked', 'node_modules')
  const sharp = join(native, '@img', 'sharp-win32-x64', 'lib')
  const onnx = join(native, 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64')
  const sharpFiles = readdirSync(sharp)
  const binding = sharpFiles.find((name) => name.endsWith('.node'))
  const vipsCpp = sharpFiles.find(
    (name) => name.startsWith('libvips-cpp-') && name.endsWith('.dll'),
  )
  assert.ok(binding && vipsCpp, 'Missing sharp native libraries')
  for (const file of [
    join(sharp, binding),
    join(sharp, 'libvips-42.dll'),
    join(sharp, vipsCpp),
    join(onnx, 'onnxruntime_binding.node'),
    join(onnx, 'onnxruntime.dll'),
  ]) {
    const bytes = readFileSync(file)
    assert.equal(bytes.readUInt16LE(bytes.readUInt32LE(60) + 4), 0x8664, file)
  }
  console.log(
    `PASS application entries, ${visited.size - 1} dependencies and Windows x64 native bindings`,
  )
}

function tree(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)))
    .sort()
}
function verifyResources() {
  for (const item of source.build.extraResources) {
    const from = join(root, item.from)
    const to = join(resources, item.to)
    if (statSync(from).isFile()) {
      assert.equal(digest(readFileSync(to)), digest(readFileSync(from)), item.to)
      continue
    }
    const included = tree(from).filter(
      (file) => !item.filter || file.endsWith('.json.gz') || file === 'manifest.json',
    )
    assert.deepEqual(tree(to), included, item.to)
    for (const file of included) {
      assert.equal(
        digest(readFileSync(join(to, file))),
        digest(readFileSync(join(from, file))),
        file,
      )
    }
  }
  assert.equal(
    JSON.parse(readFileSync(join(resources, 'default-data', 'manifest.json'), 'utf8')).zhUser,
    0,
  )
  console.log('PASS bundled skills, templates, dictionary, icons and MCP runtime')
}

for (const doc of ['README.md', 'CHANGELOG.md']) {
  assert.ok(readFileSync(join(root, doc), 'utf8').includes('v' + version), `Check ${doc} version`)
}
assert.equal(lock.version, version)
assert.equal(lock.packages[''].version, version)
verifyUpdate()
verifyDependencies()
verifyResources()
let embedded
for (const file of [installer, installer + '.blockmap', 'latest.yml', portable]) {
  const data = readFileSync(join(output, file))
  if (file.endsWith('.exe')) {
    const payload = payloadDigest(data, file)
    if (file === installer) {
      embedded = payload
    } else {
      assert.equal(
        payload,
        embedded,
        'Installer and portable packages contain different applications',
      )
    }
  }
  console.log(digest(data) + '  ' + file)
}
