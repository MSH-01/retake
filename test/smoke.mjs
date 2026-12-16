// Packs Retake, installs it the way a user would, and makes a video in an empty folder.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = realpathSync(mkdtempSync(join(tmpdir(), 'retake-smoke-')))
const project = join(work, 'project')
mkdirSync(project)
const running = []
const run = (file, args, cwd = project) => execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const until = async (what, check) => {
  for (let i = 0; i < 100; i++) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out: ${what}`)
}
const pngSize = (file) => [16, 20].map((at) => readFileSync(file).readUInt32BE(at))

try {
  const [{ filename }] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', work], repo))
  run('npm', ['install', '--global', '--prefix', join(work, 'global'), join(work, filename)])
  const retake = join(work, 'global', 'bin', 'retake')

  // The MCP server starts before there is a project, as it does when an agent is asked to set one up
  const mcp = spawn(retake, ['mcp'], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] })
  running.push(mcp)
  const replies = new Map()
  let changed = false
  createInterface({ input: mcp.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'notifications/tools/list_changed') changed = true
    if (message.id) replies.set(message.id, message.result ?? message.error)
  })
  let id = 0
  const tell = (method, params) => mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  const ask = (method, params = {}) => {
    const call = ++id
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: call, method, params })}\n`)
    return until(method, () => replies.get(call))
  }
  const toolNames = async () => (await ask('tools/list')).tools.map((tool) => tool.name)
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } })
  tell('notifications/initialized')
  assert.deepEqual(await toolNames(), ['guide'])
  assert.match((await ask('tools/call', { name: 'guide', arguments: {} })).content[0].text, /^# Making videos with Retake/)

  console.log(run(retake, ['init']))
  await until('the tools to appear', () => changed)
  assert.ok((await toolNames()).includes('watch_notes'))

  const studio = spawn(retake, ['--port', '4390'], { cwd: project, stdio: 'inherit' })
  running.push(studio)
  await until('the studio', () => fetch('http://127.0.0.1:4390/__retake/scenes').then((response) => response.ok, () => false))

  const frame = run(retake, ['frame', '--scene', 'intro', '--at_ms', '3000']).split('\n')[0]
  assert.deepEqual(pngSize(frame), [2560, 1440])
  assert.match(run(retake, ['frame', '--scene', 'intro', '--at_ms', '99999']), /last frame: it is 4\.00s long/)
  const still = JSON.parse(run(retake, ['export', '--scene', 'intro', '--format', 'png', '--at_ms', '3000', '--scale', '1']))
  assert.deepEqual(pngSize(still.file), [1280, 720])
  const shot = (await ask('tools/call', { name: 'frame', arguments: { scene: 'intro', at_ms: 3000 } })).content[0]
  assert.equal(shot.type, 'image')

  const post = (path, body) => fetch(`http://127.0.0.1:4390/__retake/${path}`, { method: 'POST', body: JSON.stringify(body) }).then((response) => response.json())
  const note = await post('notes?scene=intro', { text: 'Slower', at: 500 })
  await post('agent?scene=intro', {})
  assert.equal(JSON.parse(run(retake, ['watch_notes'])).notes[0].id, note.id)
  run(retake, ['acknowledge', '--id', note.id])
  assert.equal(JSON.parse(run(retake, ['resolve', '--id', note.id, '--name', 'Slower title'])).status, 'resolved')

  if (process.env.SMOKE_VIDEO) {
    const video = JSON.parse(run(retake, ['export', '--scene', 'intro', '--scale', '1']))
    assert.ok(existsSync(video.file))
    console.log(run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,duration', '-of', 'csv=p=0', video.file]))
  }
  console.log('ok')
} finally {
  for (const child of running) child.kill()
  if (!process.env.SMOKE_KEEP) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  else console.log(work)
}
