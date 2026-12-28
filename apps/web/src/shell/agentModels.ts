import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

type Agent = Parameters<ReturnType<typeof useRpc>['bots']['setAgentModel']>[0]['agent']
export interface AgentOption { agent: Agent; computerId: string; machineName: string; model: string }

interface AgentInfo { name: string; provider: string; plan: string; vendor: string; install: string; login: string }
/** Từng CLI ở mọi chỗ hiện cho người dùng. `provider` là id logo trong danh mục. */
export const AGENTS: Record<Agent, AgentInfo> = {
  codex: { name: 'Codex', provider: 'chatgpt', plan: 'ChatGPT', vendor: 'OpenAI', install: 'npm install -g @openai/codex', login: 'codex login --device-auth' },
  claude: { name: 'Claude Code', provider: 'anthropic', plan: 'Claude', vendor: 'Anthropic', install: 'npm install -g @anthropic-ai/claude-code', login: 'claude auth login' },
  grok: { name: 'Grok Build', provider: 'supergrok', plan: 'SuperGrok', vendor: 'xAI', install: 'curl -fsSL https://x.ai/cli/install.sh | bash', login: 'grok login' },
  copilot: { name: 'Copilot CLI', provider: 'copilot', plan: 'Copilot', vendor: 'GitHub', install: 'npm install -g @github/copilot', login: 'copilot login' },
  opencode: { name: 'OpenCode', provider: 'opencode-plan', plan: 'OpenCode Go', vendor: 'OpenCode', install: 'npm install -g opencode-ai', login: 'opencode auth login' },
  muse: { name: 'Muse Code', provider: 'meta', plan: 'Muse', vendor: 'Meta', install: 'curl -fsSL https://dev.meta.ai/install.sh | bash', login: 'muse login' },
}
export const AGENT_IDS = Object.keys(AGENTS) as Agent[]
/** Thứ tự CLI ở mọi danh sách. */
export const byAgent = (a: { agent: Agent }, b: { agent: Agent }) => AGENT_IDS.indexOf(a.agent) - AGENT_IDS.indexOf(b.agent)
export const AGENT_NAMES = Object.fromEntries(AGENT_IDS.map((id) => [id, AGENTS[id].name])) as Record<Agent, string>

/** Model chạy bằng CLI mà bot ở space này chọn được: máy của người xem, chỉ trong space cá nhân, máy đã đăng nhập và không bị chặn. */
export function useAgentOptions(spaceId: string | undefined): AgentOption[] {
  const rpc = useRpc()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const ov = useQuery({ queryKey: ['models', 'overview'], queryFn: () => rpc.models.overview() })
  if (!spaces.data?.find((s) => s.id === spaceId)?.isPersonal) return []
  return (ov.data?.machineAgents ?? []).filter((m) => m.found && m.measured && m.active && m.accountType && !m.policyBlocks)
    .flatMap((m) => m.models.map((x) => ({ agent: m.agent, computerId: m.computerId, machineName: m.machineName, model: x.id })))
}

export function useSetAgentModel(botId: string | undefined) {
  const rpc = useRpc(); const qc = useQueryClient()
  return useMutation({
    mutationFn: (o: Pick<AgentOption, 'agent' | 'computerId' | 'model'>) => rpc.bots.setAgentModel({ id: botId!, agent: o.agent, computerId: o.computerId, model: o.model }),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['bots'] }); void qc.invalidateQueries({ queryKey: ['bot-models', botId] }); void qc.invalidateQueries({ queryKey: ['models'] }) },
  })
}

/** Hai máy trở lên thì "máy này" không còn rõ là máy nào. */
export const machineLabel = (options: AgentOption[], o: AgentOption) => (new Set(options.map((x) => x.computerId)).size > 1 ? o.machineName : 'máy này')

/** Mỗi CLI một nhóm trong bộ chọn model. */
export function agentGroups(options: AgentOption[]) {
  const place = new Set(options.map((x) => x.computerId)).size > 1 ? 'Trên máy của bạn' : 'Trên máy này'
  return AGENT_IDS.flatMap((agent) => {
    const list = options.filter((o) => o.agent === agent)
    return list.length ? [{ agent, head: `${place} · ${AGENTS[agent].name}`, options: list }] : []
  })
}
