#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG, configIn, findRoot, loadConfig, projectPackage } from '../server/config.mjs'
import { createStore } from '../server/store.mjs'

const retakeRoot = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const command = args[0] && !args[0].startsWith('--') ? args[0] : 'dev'
const rest = command === args[0] ? args.slice(1) : args
const flag = (name) => {
  const index = rest.indexOf(`--${name}`)
  return index >= 0 ? rest[index + 1] : undefined
}

async function project() {
  const root = findRoot()
  if (!root) {
    console.error(`No ${CONFIG} here or above. Run \`retake init\` to make one.`)
    process.exit(1)
  }
  const config = await loadConfig(root)
  return { config, store: createStore(root, config.scenes) }
}

function reactAliases(root) {
  return ['react-dom', 'react'].flatMap((name) => {
    const dir = projectPackage(root, name) ?? projectPackage(retakeRoot, name)
    return dir ? [{ find: new RegExp(`^${name}(?=/|$)`), replacement: dir }] : []
  })
}

async function dev() {
  const { config, store } = await project()
  const { createServer } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const { retakePlugin } = await import('../server/plugin.mjs')
  const { sourcePlugin } = await import('../server/source.mjs')
  const server = await createServer({
    configFile: false,
    root: join(retakeRoot, 'app'),
    plugins: [react({ babel: { plugins: [sourcePlugin({ root: config.root, skip: [join(retakeRoot, 'app')] })] } }), retakePlugin({ config, store, skip: [join(retakeRoot, 'app'), join(retakeRoot, 'src')] })],
    resolve: {
      alias: [{ find: /^(retake|cue)$/, replacement: join(retakeRoot, 'src', 'index.ts') }, ...config.alias, ...reactAliases(config.root)],
      dedupe: ['react', 'react-dom'],
    },
    server: { host: '127.0.0.1', port: Number(flag('port')) || 4300, fs: { allow: [retakeRoot, config.root] } },
    optimizeDeps: {
      entries: [join(retakeRoot, 'app', 'index.html'), ...[...config.scenes.values()].flatMap((scene) => scene.entry ?? [])],
      include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', 'react/jsx-runtime'],
    },
    cacheDir: join(config.root, 'node_modules', '.cache', 'retake', 'vite'),
    build: { target: 'es2022' },
    esbuild: { target: 'es2022' },
  })
  await server.listen()
  const scenes = [...config.scenes.keys()]
  console.log(`\n  retake studio  ${server.resolvedUrls?.local[0] ?? ''}\n  ${scenes.length} scene${scenes.length === 1 ? '' : 's'}: ${scenes.join(', ')}\n  notes in ${store.notesDir}\n`)
}

async function mcp() {
  const { serveMcp, serveIdle } = await import('../server/mcp.mjs')
  const root = findRoot()
  if (!root) return serveIdle(process.cwd())
  const config = await loadConfig(root)
  await serveMcp({ config, store: createStore(root, config.scenes) })
}

async function init() {
  const file = join(process.cwd(), CONFIG)
  if (configIn(process.cwd())) {
    console.error(`${basename(configIn(process.cwd()))} already exists.`)
    process.exit(1)
  }
  const entry = rest[0] ?? 'src/Animation.tsx'
  const name = (entry.split('/').pop() ?? 'scene').replace(/\.[jt]sx?$/, '').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  await writeFile(file, `${JSON.stringify({ scenes: { [name]: entry } }, null, 2)}\n`)
  console.log(`Wrote ${CONFIG} with one scene, ${name} (${entry}). Run \`retake\` to open the studio.`)
}

const commands = { dev, mcp, init }
if (!commands[command]) {
  console.error(`Unknown command: ${command}. Use retake, retake mcp or retake init.`)
  process.exit(1)
}
await commands[command]()
