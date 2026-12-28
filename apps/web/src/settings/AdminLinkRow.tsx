import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'

/**
 * Dòng "Quản trị công ty" (bản vẽ cd-quan-tri): chỉ chủ sở hữu và quản trị thấy. Mở trang quản trị `/admin…` bằng navigate
 * (lib/route.ts chưa có tuyến /admin riêng; Task 10 thêm).
 */
export function AdminLinkRow({ to }: { to?: string }) {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  if (!me.data || me.data.role === 'member') return null
  return (
    <div className="kn-card sc-admin">
      <button type="button" className="kn-row kn-link" onClick={() => navigate(to ?? '/admin')}>
        <span className="kn-ic"><Icon name="shield" /></span>
        <span className="kn-text">
          <span className="kn-name">Quản trị công ty</span>
          <span className="kn-sub">Thành viên, kho skill và kết nối của công ty đã chuyển sang trang quản trị.</span>
        </span>
        <span className="sc-go">Mở trang quản trị</span>
        <Icon name="chevron" />
      </button>
    </div>
  )
}

/** ?settings=members cũ: quản trị thấy dòng mở Thành viên ở trang quản trị; thành viên thấy một câu, không để thân trống. */
export function MembersMoved() {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  if (!me.data) return null
  if (me.data.role === 'member') return <p className="muted">Danh sách thành viên do quản trị công ty quản lý.</p>
  return <AdminLinkRow to="/admin/members" />
}
