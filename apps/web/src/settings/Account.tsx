import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { Passkeys } from './Passkeys.tsx'

const ZONES = ['Asia/Ho_Chi_Minh', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Bangkok', 'Asia/Seoul', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC']
const zones = (cur: string) => {
  // Danh sách của trình duyệt không có UTC.
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ZONES
  return [...new Set([cur, ...all, 'UTC'])]
}

/** Tab Tài khoản (bản vẽ 3H): hồ sơ, múi giờ, khoá đăng nhập, đăng xuất ở cuối. */
export function Account({ onSignOut }: { onSignOut?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const [name, setName] = useState('')
  useEffect(() => { if (me.data) setName(me.data.user.name) }, [me.data])
  const done = () => qc.invalidateQueries({ queryKey: ['me'] })
  const save = useMutation({ mutationFn: () => rpc.me.update({ name: name.trim() }), onSuccess: done })
  const tz = useMutation({ mutationFn: (timezone: string) => rpc.me.update({ timezone }), onSuccess: done })
  const m = me.data
  return (
    <section>
      <h2>Tài khoản</h2>
      {me.isPending && <p className="kn-empty">Đang tải…</p>}
      <div className="block">
        <div className="acct-id">
          <span className="avatar" style={{ ['--h' as string]: 205 }}>{(m?.user.name ?? '?').trim().split(/\s+/).at(-1)?.[0]?.toUpperCase()}</span>
          <div className="field"><label htmlFor="st-name">Tên hiển thị</label>
            <div className="acct-name"><input id="st-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              <button type="button" className="btn-primary" disabled={!name.trim() || name.trim() === m?.user.name || save.isPending} onClick={() => save.mutate()}>Lưu</button></div>
          </div>
        </div>
        {m && <p className="sum">{m.user.email} · Tổ chức {m.org.name}</p>}
        {save.isSuccess && <span className="saved">Đã lưu</span>}
        {save.error && <p className="form-error" role="alert">{(save.error as Error).message}</p>}
      </div>
      <div className="block">
        <div className="field"><label htmlFor="st-tz">Múi giờ</label>
          {m && <select id="st-tz" value={tz.isPending && tz.variables ? tz.variables : m.timezone} onChange={(e) => tz.mutate(e.target.value)}>
            {zones(m.timezone).map((z) => <option key={z} value={z}>{z}</option>)}
          </select>}
        </div>
        <p className="sum">Lịch việc tự động tạo sau này chạy theo múi giờ này.</p>
        {tz.error && <p className="form-error" role="alert">{(tz.error as Error).message}</p>}
      </div>
      <Passkeys />
      <div className="block notify-row">
        <div className="t"><b>Đăng xuất</b><p>Thoát khỏi aris trên trình duyệt này. Bot vẫn chạy tiếp các lịch việc.</p></div>
        <button type="button" className="ghost" onClick={onSignOut}>Đăng xuất</button>
      </div>
    </section>
  )
}
