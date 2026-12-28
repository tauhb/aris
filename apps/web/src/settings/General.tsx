import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { desktop, type DesktopInfo } from '../lib/desktop.ts'
import { permission, type NotifyPermission } from '../lib/notify.ts'
import { setDensity, useDensity } from '../lib/density.ts'
import { setMotion, useMotion } from '../lib/motion.ts'
import { setTheme, useTheme } from '../lib/theme.ts'

/** Hộp hỏi quyền của trình duyệt chỉ hiện khi người dùng bấm nút. */
function BrowserNotify() {
  const [state, setState] = useState<NotifyPermission>(permission)
  return (
    <div className="block notify-row">
      <div className="t"><b>Thông báo trình duyệt</b><p>Báo khi bot xong việc hoặc cần bạn, trong lúc aris đang mở. Chỉ ghi tên bot và loại việc.</p>
        {state === 'denied' && <p className="warn">Trình duyệt đang chặn thông báo của aris. Mở cài đặt trang trong trình duyệt để bật lại.</p>}
        {state === 'unsupported' && <p>Trình duyệt này không hỗ trợ thông báo.</p>}
      </div>
      {state === 'granted' && <span className="saved">Đã bật</span>}
      {state === 'default' && <button type="button" className="btn-primary" onClick={() => void Notification.requestPermission().then(setState)}>Bật thông báo</button>}
    </div>
  )
}

/** Dòng App desktop: trong app thì ghi bản; trên trình duyệt thì link tải theo máy chủ và nút mở bằng app. */
function DesktopApp() {
  const d = desktop()
  const [info, setInfo] = useState<DesktopInfo | null | 'err'>(null)
  useEffect(() => { if (!d) fetch('/api/desktop/info').then((r) => (r.ok ? r.json() : 'err')).then(setInfo, () => setInfo('err')) }, [d])
  if (d) return <div className="block notify-row"><div className="t"><b>App desktop</b><p>{`Bạn đang dùng app desktop ${d.version}`}</p></div></div>
  const i = info && info !== 'err' ? info : null
  const links = i ? ([['Tải cho Mac (chip Apple)', i.mac], ['Tải cho Mac (chip Intel)', i.macIntel], ['Tải cho Windows', i.windows]] as const).filter(([, u]) => u) : []
  const open = `aris://ket-noi?may-chu=${encodeURIComponent(location.origin)}`
  return (
    <div className="block desktop-app">
      <b>App desktop</b>
      {info !== null && !links.length && <p className="t">Máy chủ chưa có bản app desktop nào</p>}
      {links.length > 0 && <div className="desktop-dl">{links.map(([l, u]) => <a key={l} className="ghost" href={u!} download><Icon name="download" />{l}</a>)}</div>}
      <div><a className="ghost" href={open}><Icon name="monitor" />Mở bằng app desktop</a></div>
    </div>
  )
}

export function General() {
  const { choice: theme } = useTheme()
  const { motion, reduced } = useMotion()
  const density = useDensity()
  return (
    <section>
      <h2>Chung</h2>
      <div className="block">
        <div className="switch-row"><span className="t">Giao diện</span>
          <fieldset className="seg" aria-label="Giao diện">
            {([['dark', 'Tối'], ['light', 'Sáng'], ['system', 'Theo máy']] as const).map(([v, l]) => (
              <button type="button" key={v} aria-pressed={theme === v} onClick={() => setTheme(v)}>{l}</button>
            ))}
          </fieldset>
        </div>
        <div className="switch-row"><span className="t">Hiệu ứng</span>
          <fieldset className="seg" aria-label="Hiệu ứng" disabled={reduced}>
            {([['full', 'Đầy đủ'], ['normal', 'Vừa phải'], ['off', 'Tắt']] as const).map(([v, l]) => (
              <button type="button" key={v} aria-pressed={motion === v} onClick={() => setMotion(v)}>{l}</button>
            ))}
          </fieldset>
        </div>
        <div className="switch-row"><span className="t">Mật độ danh sách</span>
          <fieldset className="seg" aria-label="Mật độ danh sách">
            {([['normal', 'Thường'], ['compact', 'Gọn']] as const).map(([v, l]) => (
              <button type="button" key={v} aria-pressed={density === v} onClick={() => setDensity(v)}>{l}</button>
            ))}
          </fieldset>
        </div>
      </div>
      <BrowserNotify />
      <DesktopApp />
    </section>
  )
}
