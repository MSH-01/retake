#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG, configIn, findChrome, findRoot, loadConfig, projectPackage } from '../server/config.mjs'
import { createStore } from '../server/store.mjs'

const retakeRoot = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const asked = { '--help': 'help', '-h': 'help', '--version': 'version', '-v': 'version' }[args[0]]
const command = asked ?? (args[0] && !args[0].startsWith('-') ? args[0] : 'dev')
const rest = command === args[0] ? args.slice(1) : args
const flag = (name) => {
  const index = rest.indexOf(`--${name}`)
  return index >= 0 ? rest[index + 1] : undefined
}

function fail(text) {
  console.error(text)
  process.exit(1)
}

async function project() {
  const root = findRoot()
  if (!root) fail(`No ${CONFIG} here or above. Run \`retake init\` to make one.`)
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
      alias: [{ find: /^(retake-studio|retake|cue)$/, replacement: join(retakeRoot, 'src', 'index.js') }, ...config.alias, ...reactAliases(config.root)],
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
  if (!config.chrome) console.warn(`\n  ${(await import('../server/studio.mjs')).NO_CHROME}`)
  console.log(`\n  retake studio  ${server.resolvedUrls?.local[0] ?? ''}\n  ${scenes.length} scene${scenes.length === 1 ? '' : 's'}: ${scenes.join(', ')}\n  notes in ${store.notesDir}\n`)
}

async function mcp() {
  const { serveMcp } = await import('../server/mcp.mjs')
  await serveMcp(async () => {
    const root = findRoot()
    if (!root) return null
    const config = await loadConfig(root)
    return { config, store: createStore(root, config.scenes) }
  })
}

async function init() {
  const root = process.cwd()
  const { NO_CHROME, hasFfmpeg } = await import('../server/studio.mjs')
  if (configIn(root)) fail(`${basename(configIn(root))} already exists. Add scenes to it, or run \`retake\` to open the studio.`)
  const entry = relative(root, resolve(root, rest[0] ?? 'src/Intro.tsx')).split('\\').join('/')
  const file = join(root, entry)
  const name = basename(entry, extname(entry)).replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const starter = !existsSync(file)
  if (starter) {
    if (!/\.[jt]sx$/.test(entry)) fail(`${entry} does not exist. Give a component file, or a .tsx path to make one at.`)
    const css = file.replace(/\.[jt]sx$/, '.css')
    if (existsSync(css)) fail(`${relative(root, css)} is in the way of a new scene. Pick another name.`)
    await mkdir(dirname(file), { recursive: true })
    const source = await readFile(join(retakeRoot, 'starter', 'Intro.tsx'), 'utf8')
    const plain = entry.endsWith('.jsx') ? source.replace('const STEPS: [number, () => void][]', 'const STEPS') : source
    await writeFile(file, plain.replace('./Intro.css', `./${basename(css)}`))
    await copyFile(join(retakeRoot, 'starter', 'Intro.css'), css)
  }
  await writeFile(join(root, CONFIG), `${JSON.stringify({ scenes: { [name]: starter ? { entry, widths: { desktop: 1280 } } : entry } }, null, 2)}\n`)
  // Notes are worth committing; these are not
  await mkdir(join(root, '.retake'), { recursive: true })
  await writeFile(join(root, '.retake', '.gitignore'), 'exports\nhistory\n')
  const chrome = findChrome() ?? process.env.CHROME_PATH
  console.log(`Wrote ${CONFIG} with one scene, ${name} (${entry}${starter ? ', a starter to build on' : ''}).`)
  if (!chrome) console.log(`Missing: ${NO_CHROME}`)
  if (!hasFfmpeg()) console.log('Missing: ffmpeg, which MP4 and GIF exports need. Everything else works without it.')
  console.log('\nNext:\n  retake           open the studio (keeps running)\n  retake connect   add Retake to your coding agent\n  retake guide     how to write scenes, for agents and people')
}

async function connect() {
  const { command: launch, createAgents } = await import('../server/agents.mjs')
  const agents = createAgents(process.cwd())
  const only = rest[0]
  if (only && !agents.has(only)) fail(`Retake can connect to claude or codex, not ${only}.`)
  const found = (await agents.list()).filter((agent) => agent.installed && (!only || agent.id === only))
  for (const agent of found) {
    if (!agent.connected) await agents.connect(agent.id).catch((error) => fail(error.message))
    console.log(`${agent.title}: ${agent.connected ? 'already connected' : 'connected. Sessions that are already open need restarting'}.`)
  }
  if (found.length) return
  const [program, ...programArgs] = launch()
  console.log(`${only ? `${only} is not on your PATH.` : 'Found neither Claude Code nor Codex.'} For another MCP client, add this stdio server:\n\n${JSON.stringify({ mcpServers: { retake: { command: program, args: programArgs } } }, null, 2)}`)
}

// The agent's MCP tools, from a shell: `retake resolve --id 1a2b3c4d --name "Softer landing"`
async function tool() {
  const [{ createTools }, { config, store }] = await Promise.all([import('../server/mcp.mjs'), project()])
  const found = createTools({ config, store }).tools.get(command)
  if (!found) fail(`Unknown command: ${command}. Run \`retake help\` for the list.`)
  const known = found.spec.inputSchema.shape
  const options = `${command} takes: ${Object.keys(known).map((key) => `--${key}`).join(' ') || 'no options'}`
  const input = {}
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i].replace(/^--/, '')
    if (!rest[i].startsWith('--') || !Object.hasOwn(known, key) || rest[i + 1] === undefined) fail(`${rest[i]}: ${options}`)
    const number = known[key].safeParse(rest[i + 1]).success ? NaN : Number(rest[i + 1])
    input[key] = Number.isNaN(number) ? rest[i + 1] : number
  }
  const parsed = found.spec.inputSchema.safeParse(input)
  if (!parsed.success) fail(`${parsed.error.issues.map((issue) => `--${issue.path.join('.')}: ${issue.message}`).join('\n')}\n${options}`)
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort())
  const { content } = await found.run(parsed.data, { mcpReq: { signal: stop.signal } })
  for (const item of content) {
    if (item.type === 'text') console.log(item.text)
    else {
      const file = join(tmpdir(), `retake-${command}-${Date.now()}.png`)
      await writeFile(file, Buffer.from(item.data, 'base64'))
      console.log(file)
    }
  }
}

const guide = async () => console.log((await import('../server/mcp.mjs')).readGuide())
const version = async () => console.log((await import('../server/mcp.mjs')).VERSION)
const help = () => console.log(`Retake: a video editing studio for you and your agent

  retake [--port 4300]     open the studio on this project; keeps running
  retake init [file]       set a project up, with a starter scene or a component you have
  retake connect [agent]   add Retake to Claude Code (claude) or Codex (codex)
  retake guide             how to make a video: written for agents, start here
  retake mcp               the MCP server, which your agent runs

The agent's tools also work from a shell:

  retake scenes
  retake frame --scene intro --at_ms 1200
  retake export --scene intro --format mp4
  retake list_notes
  retake watch_notes       waits for Start agent
  retake acknowledge --id 1a2b3c4d
  retake resolve --id 1a2b3c4d --name "Softer landing"
  retake reply --id 1a2b3c4d --message "Which logo?"
  retake dismiss --id 1a2b3c4d --reason "Already gone"`)

const commands = { dev, mcp, init, connect, guide, version, help }
try {
  await (Object.hasOwn(commands, command) ? commands[command] : tool)()
} catch (error) {
  fail(error.message)
}
