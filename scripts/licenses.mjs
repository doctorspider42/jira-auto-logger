// Collects the open-source packages that ship inside the app, with their
// license texts, into src/renderer/src/licenses.json - shown in Settings.
// Runs before every web build, so a release always lists what it contains.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(root, 'src/renderer/src/licenses.json')
// Everything a release is built for, so the file is the same on every machine.
const TARGETS = ['x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-unknown-linux-gnu']

const texts = []
const textIndex = new Map()

/** Indexes of the license texts found in a package's folder. */
function licenseTexts(folder, license) {
  let files = readdirSync(folder, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(un)?licen[sc]e|^copying|^notice/i.test(f.name))
    .map((f) => f.name)
    .sort()
  // With a choice of licenses, the MIT text alone is enough.
  const mit = files.filter((name) => /mit/i.test(name))
  if (mit.length > 0 && !/ AND /.test(license)) files = [...mit, ...files.filter((name) => /^notice/i.test(name))]
  const found = files.map((name) => {
    const text = readFileSync(join(folder, name), 'utf8').replace(/\r\n/g, '\n').trim()
    if (!textIndex.has(text)) textIndex.set(text, texts.push(text) - 1)
    return textIndex.get(text)
  })
  return [...new Set(found)]
}

const webUrl = (url) => {
  const clean = (url ?? '').replace(/^git\+/, '').replace(/^git:/, 'https:').replace(/\.git$/, '')
  return /^https?:\/\//.test(clean) ? clean : /^[\w.-]+\/[\w.-]+$/.test(clean) ? `https://github.com/${clean}` : ''
}

function npmPackages() {
  const readJson = (folder) => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  const found = new Map()
  const visit = (name, from, direct) => {
    // Node's own lookup: the nearest node_modules on the way up.
    let folder = from
    while (!existsSync(join(folder, 'node_modules', name, 'package.json'))) {
      if (folder === root) throw new Error(`${name} is not installed - run npm install`)
      folder = dirname(folder)
    }
    folder = join(folder, 'node_modules', name)
    if (found.has(folder)) return
    const pkg = readJson(folder)
    const license = pkg.license ?? ''
    found.set(folder, {
      name,
      version: pkg.version,
      license,
      url: webUrl(typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) || `https://www.npmjs.com/package/${name}`,
      direct,
      texts: licenseTexts(folder, license)
    })
    for (const dependency of Object.keys(pkg.dependencies ?? {})) visit(dependency, folder, false)
  }
  const direct = Object.keys(readJson(root).dependencies)
  // Direct ones first, so none is taken for a dependency of another.
  for (const name of direct) visit(name, root, true)
  for (const entry of found.values()) entry.direct = direct.includes(entry.name)
  return [...found.values()]
}

function cratePackages() {
  const found = new Map()
  for (const target of TARGETS) {
    const metadata = JSON.parse(
      execFileSync(
        'cargo',
        ['metadata', '--format-version', '1', '--filter-platform', target, '--manifest-path', join(root, 'src-tauri/Cargo.toml')],
        { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }
      )
    )
    const packages = new Map(metadata.packages.map((p) => [p.id, p]))
    const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]))
    // Build and dev dependencies never reach the binary.
    const shipped = (id) => nodes.get(id).deps.filter((d) => d.dep_kinds.some((k) => k.kind === null)).map((d) => d.pkg)
    const direct = new Set(shipped(metadata.resolve.root))
    const queue = [...direct]
    const seen = new Set()
    while (queue.length > 0) {
      const id = queue.pop()
      if (seen.has(id)) continue
      seen.add(id)
      queue.push(...shipped(id))
      const crate = packages.get(id)
      const key = `${crate.name}@${crate.version}`
      const known = found.get(key)
      if (known) known.direct ||= direct.has(id)
      else {
        const license = (crate.license ?? '').replace(/\s*\/\s*/g, ' OR ')
        found.set(key, {
          name: crate.name,
          version: crate.version,
          license,
          url: webUrl(crate.repository) || `https://crates.io/crates/${crate.name}`,
          direct: direct.has(id),
          texts: licenseTexts(dirname(crate.manifest_path), license)
        })
      }
    }
  }
  return [...found.values()]
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1)
const packages = [...npmPackages().sort(byName), ...cratePackages().sort(byName)]
const unlicensed = packages.filter((p) => !p.license)
if (unlicensed.length > 0) console.warn(`No license declared: ${unlicensed.map((p) => p.name).join(', ')}`)
// One package per line keeps the diff readable.
const lines = (items) => items.map((item) => `    ${JSON.stringify(item)}`).join(',\n')
writeFileSync(output, `{\n  "packages": [\n${lines(packages)}\n  ],\n  "texts": [\n${lines(texts)}\n  ]\n}\n`)
console.log(`${packages.length} packages, ${texts.length} license texts -> ${output}`)
