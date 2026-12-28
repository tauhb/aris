import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { copyText } from '../chat/text.ts'
import { useRpc } from '../lib/rpc.ts'

type Target = 'device' | 'remote'
type Os = 'darwin' | 'linux'
type Arch = 'arm64' | 'amd64'

function Cmd({ text, label, code }: { text: string; label: string; code?: string }) {
  const [done, setDone] = useState(false)
  const at = code ? text.indexOf(code) : -1
  return (
    <div className="pair-cmd">
      <code>{at < 0 ? text : <>{text.slice(0, at)}<em>{code}</em>{text.slice(at + code!.length)}</>}</code>
      <button type="button" className="pair-copy" aria-label={label} title={done ? 'Đã sao chép' : label}
        onClick={() => void copyText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }).catch(() => {})}>
        <Icon name={done ? 'check' : 'copy'} /></button>
    </div>
  )
}

/** Hộp "Ghép máy mới" (bản vẽ 2E): mã một lần, lệnh tải và ghép, tự chuyển "Đã nối" khi máy mới xuất hiện. */
export function PairDialog({ spaceId, canDevice, canRemote, knownIds, onClose, pollMs = 2000 }: {
  spaceId: string; canDevice: boolean; canRemote: boolean; knownIds: readonly string[]; onClose: () => void; pollMs?: number
}) {
  const rpc = useRpc()
  const [target, setTarget] = useState<Target>(canDevice ? 'device' : 'remote')
  const [os, setOs] = useState<Os>(target === 'device' ? 'darwin' : 'linux')
  const [arch, setArch] = useState<Arch>(target === 'device' ? 'arm64' : 'amd64')
  const [now, setNow] = useState(Date.now())
  const start = useMutation({ mutationFn: (t: Target) => rpc.computer.pairStart({ spaceId, target: t }) })
  // biome-ignore lint/correctness/useExhaustiveDependencies: tạo mã mới mỗi lần đổi loại máy
  useEffect(() => { start.mutate(target) }, [target])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  // Chụp danh sách lúc mở hộp: trang cha dùng chung cache ['devices'], máy mới sẽ lọt vào knownIds ngay khi vừa ghép.
  const [known] = useState(() => new Set(knownIds))
  const dv = useQuery({ queryKey: ['devices', spaceId], queryFn: () => rpc.computer.devices({ spaceId }), refetchInterval: pollMs })
  const joined = dv.data?.devices.find((d) => !known.has(d.id))

  const p = start.data
  const left = p ? Math.max(0, new Date(p.expiresAt).getTime() - now) : 0
  const base = p?.baseUrl || p?.command.split(' ')[2] || window.location.origin
  const pick = (t: Target) => { setTarget(t); setOs(t === 'device' ? 'darwin' : 'linux'); setArch(t === 'device' ? 'arm64' : 'amd64') }

  return (
    <div className="cmp-overlay">
      <div className="cmp-dialog pair" role="dialog" aria-modal="true" aria-labelledby="pair-h">
        <h2 id="pair-h">{joined ? 'Đã nối' : 'Ghép máy mới'}</h2>
        {joined ? (
          <p className="pair-ok"><Icon name="check" /><span><b>{joined.name}</b> đã ghép vào space. Chạy <span className="mono">./aris-hand run</span> để bot dùng được máy.</span></p>
        ) : (<>
          {canDevice && canRemote && (
            <fieldset className="cmp-seg" aria-label="Loại máy">
              <button type="button" aria-pressed={target === 'device'} onClick={() => pick('device')}>Mac của bạn</button>
              <button type="button" aria-pressed={target === 'remote'} onClick={() => pick('remote')}>VPS của space</button>
            </fieldset>
          )}
          <div>
            <span className="faint small">Mã ghép đôi · dùng một lần</span>
            {p ? (
              <div className="pair-code"><b>{p.code}</b>
                {left > 0 ? <span className="muted">còn {Math.floor(left / 60_000)}:{String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}</span>
                  : <button type="button" className="cmp-btn" onClick={() => start.mutate(target)}>Mã hết hạn · tạo mã mới</button>}</div>
            ) : <div className="pair-code"><span className="muted">{start.isError ? '' : 'Đang tạo mã…'}</span></div>}
          </div>
          {p && (
            <ol className="pair-steps">
              <li><div>{target === 'device' ? 'Mở Terminal trên Mac và tải aris-hand' : 'Trên VPS, tải aris-hand'}
                <div className="pair-pick">
                  <fieldset className="cmp-seg" aria-label="Hệ điều hành">
                    <button type="button" aria-pressed={os === 'darwin'} onClick={() => setOs('darwin')}>macOS</button>
                    <button type="button" aria-pressed={os === 'linux'} onClick={() => setOs('linux')}>Linux</button>
                  </fieldset>
                  <fieldset className="cmp-seg" aria-label="Chip">
                    <button type="button" aria-pressed={arch === 'arm64'} onClick={() => setArch('arm64')}>{os === 'darwin' ? 'Apple chip' : 'arm64'}</button>
                    <button type="button" aria-pressed={arch === 'amd64'} onClick={() => setArch('amd64')}>{os === 'darwin' ? 'Intel' : 'x86-64'}</button>
                  </fieldset>
                </div>
                <Cmd label="Sao chép lệnh tải" text={`curl -fsSL ${base}/api/hand/download/${os}/${arch} -o aris-hand && chmod +x aris-hand`} /></div></li>
              <li><div>Ghép đôi bằng mã này
                <Cmd label="Sao chép lệnh ghép" text={`./aris-hand pair ${base} ${p.code}`} code={p.code} /></div></li>
              <li><div>Cho aris-hand chạy
                <Cmd label="Sao chép lệnh chạy" text="./aris-hand run" />
                <p className="faint small">Bot chỉ làm việc trong <span className="mono">{target === 'device' ? '~/aris' : '$HOME'}</span>. Dừng bất cứ lúc nào bằng Ctrl+C hoặc <span className="mono">./aris-hand stop</span>.</p></div></li>
            </ol>
          )}
          <p className="pair-wait"><span className="dot warn" />Đang chờ máy nối vào…</p>
        </>)}
        {start.error && <p className="form-error" role="alert">{(start.error as Error).message}</p>}
        <div className="cmp-dacts"><button type="button" className={joined ? 'btn-primary' : 'cmp-btn'} onClick={onClose}>{joined ? 'Xong' : 'Đóng'}</button></div>
      </div>
    </div>
  )
}
