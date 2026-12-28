import { useQueryClient } from '@tanstack/react-query'
import { useRoute } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'

/** Bot mặc định của kênh mới: bot đang mở nếu mình sửa được và không chạy bằng CLI; không thì bot đầu tiên như vậy. Đổi được ở chi tiết kênh. */
export function usePickBot() {
  const rpc = useRpc()
  const route = useRoute()
  const qc = useQueryClient()
  return async () => {
    const list = await qc.ensureQueryData({ queryKey: ['bots', 'all'], queryFn: () => rpc.bots.list({}) })
    const usable = list.filter((b) => b.canManage && b.engine === 'dsh')
    return (route.name === 'app' && usable.find((b) => b.id === route.botId)?.id) || usable[0]?.id
  }
}
