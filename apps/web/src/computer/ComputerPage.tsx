import { useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { Replay } from './Replay.tsx'
import { Viewer } from './Viewer.tsx'

/** Trang toàn cửa sổ của máy bot: xem/điều khiển hoặc xem lại phiên. */
export function ComputerPage({ botId, view }: { botId: string; view: 'computer' | 'replay' }) {
  const rpc = useRpc()
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const bot = bots.data?.find((b) => b.id === botId)
  if (!bot) return null
  return view === 'replay' ? <Replay botId={botId} botName={bot.name} mascot={bot.mascot} /> : <Viewer botId={botId} botName={bot.name} mascot={bot.mascot} />
}
