import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/retake.mjs', import.meta.url))
const WINDOWS = process.platform === 'win32'

const onPath = (name) => (process.env.PATH ?? '').split(delimiter).filter(Boolean).flatMap((dir) => (WINDOWS ? ['.exe', '.cmd'] : ['']).map((end) => join(dir, name + end))).find((file) => existsSync(file))

// `retake` when that is this copy; otherwise its full path, so the agent starts the Retake you clicked in
export function command() {
  // npx keeps its copies in a cache that gets cleared
  if (/[\\/]_npx[\\/]/.test(BIN)) return ['npx', '-y', 'retake-studio', 'mcp']
  const linked = onPath('retake')
  try {
    if (linked && (WINDOWS || realpathSync(linked) === realpathSync(BIN))) return ['retake', 'mcp']
  } catch {}
  return [process.execPath, BIN, 'mcp']
}

const quote = (arg) => (/\s/.test(arg) ? `"${arg}"` : arg)

function run(name, args, cwd) {
  return new Promise((resolve) => {
    execFile(name, WINDOWS ? args.map(quote) : args, { cwd, timeout: 20000, shell: WINDOWS }, (error, stdout, stderr) => resolve({ ok: !error, text: `${stderr || stdout || error?.message || ''}`.trim() }))
  })
}

// `watch_notes` waits for up to an hour, longer than Codex lets a tool run
async function allowLongWaits() {
  const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
  const text = await readFile(file, 'utf8')
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trim() === '[mcp_servers.retake]')
  if (start < 0) throw new Error('no [mcp_servers.retake] section')
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.trim().startsWith('['))
  if ((end < 0 ? rest : rest.slice(0, end)).some((line) => /^\s*tool_timeout_sec\s*=/.test(line))) return
  lines.splice(start + 1, 0, 'tool_timeout_sec = 3700')
  await writeFile(file, lines.join('\n'))
}

const AGENTS = {
  claude: { title: 'Claude Code', add: () => ['mcp', 'add', '-s', 'user', 'retake', '--', ...command()] },
  codex: { title: 'Codex', add: () => ['mcp', 'add', 'retake', '--', ...command()], after: allowLongWaits },
}

/** The agents Retake can register its MCP server with, by running their own `mcp add`. */
export function createAgents(root) {
  const connected = async (id) => (await run(id, ['mcp', 'get', 'retake'], root)).ok
  return {
    has: (id) => Object.hasOwn(AGENTS, id),
    list: () => Promise.all(Object.entries(AGENTS).map(async ([id, { title }]) => {
      const installed = Boolean(onPath(id))
      return { id, title, installed, connected: installed && await connected(id) }
    })),
    async connect(id) {
      const agent = AGENTS[id]
      if (!onPath(id)) throw new Error(`${agent.title} isn't installed, or isn't on your PATH.`)
      if (await connected(id)) return
      const added = await run(id, agent.add(), root)
      if (!added.ok) throw new Error(added.text || `${agent.title} could not add Retake.`)
      await agent.after?.().catch((error) => { throw new Error(`Connected, but the tool timeout could not be raised: ${error.message}`) })
    },
  }
}
