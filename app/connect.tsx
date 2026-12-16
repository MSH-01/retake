import { useEffect, useState } from 'react'
import { CheckIcon, ClaudeIcon, OpenAIIcon } from './icons'

type Agent = { id: 'claude' | 'codex'; title: string; installed: boolean; connected: boolean }

const LOOKING: Agent[] = [{ id: 'claude', title: 'Claude Code', installed: false, connected: false }, { id: 'codex', title: 'Codex', installed: false, connected: false }]
const ICONS = { claude: ClaudeIcon, codex: OpenAIIcon }

async function ask(method: 'GET' | 'POST', query = ''): Promise<Agent[]> {
  const response = await fetch(`/__retake/connect${query}`, { method })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.agents) throw new Error(data?.error ?? 'Could not reach Retake. Is it still running?')
  return data.agents
}

// Kept between visits to the Notes tab, as each lookup starts the agents' own CLIs
let known: Agent[] | null = null

/** Which coding agents have Retake's MCP server. `agents` is null until that's known. */
export function useAgents() {
  const [agents, setAgents] = useState(known)
  const [busy, setBusy] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (known) return
    let current = true
    ask('GET').then((next) => { known = next; if (current) setAgents(next) }).catch(() => {})
    return () => { current = false }
  }, [])
  const connect = async (agent: Agent) => {
    setBusy(agent.id)
    setError(null)
    try {
      known = await ask('POST', `?agent=${agent.id}`)
      setAgents(known)
      setAdded(agent.title)
    } catch (problem) {
      setError((problem as Error).message)
    }
    setBusy(null)
  }
  return { agents, busy, added, error, connect }
}

export function AgentSetup({ agents, busy, added, error, connect }: ReturnType<typeof useAgents>) {
  return (
    <>
      <div className="ed-agents">
        {(agents ?? LOOKING).map((agent) => {
          const Icon = ICONS[agent.id]
          return (
            <div key={agent.id} className="ed-agent" data-agent={agent.id}>
              <Icon /><span>{agent.title}</span>
              {!agents ? null : agent.connected ? <em><CheckIcon />Connected</em>
                : !agent.installed ? <em>Not installed</em>
                : <button type="button" className="btn ed-flat" disabled={busy !== null} title={`Add Retake's MCP server to ${agent.title}, for all your projects`} onClick={() => void connect(agent)}>{busy === agent.id ? 'Connecting…' : 'Connect'}</button>}
            </div>
          )
        })}
      </div>
      {error ? <p className="ed-agents-note" data-error role="alert">{error}</p>
        : added && <p className="ed-agents-note" role="status">Added. Start a new {added} session in this project and say “Watch my retake notes”.</p>}
    </>
  )
}
