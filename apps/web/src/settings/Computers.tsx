import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { PairDialog } from './PairDialog.tsx'
import { AGENT_NAMES, byAgent } from '../shell/agentModels.ts'
import { agentPlan } from './models/MachineAgent.tsx'

type Rpc = ReturnType<typeof useRpc>
type Overview = Awaited<ReturnType<Rpc['computer']['overview']>>
type Machine = Overview['machines'][number]
type Devices = Awaited<ReturnType<Rpc['computer']['devices']>>
type Device = Devices['devices'][number]
type Mode = 'wait' | 'sandbox' | 'fail'
const MODE_LABEL: Record<Mode, string> = { wait: 'Chờ tối đa 5 phút', sandbox: 'Dùng máy sandbox', fail: 'Báo lỗi ngay' }
const KIND_LABEL: Record<string, string> = { command: 'Lệnh', dir: 'Đọc thư mục', write: 'Ghi thư mục', site: 'Site' }
const OS_LABEL: Record<string, string> = { darwin: 'macOS', linux: 'Linux' }

const hhmm = (d: Date | null) => (d ? new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—')
const mb = (n: number) => (n >= 1024 ? `${(n / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} GB` : `${n} MB`)
const dm = (d: Date) => { const x = new Date(d); return `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}` }
const gb = (n: number) => (n / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })
const SLEEP: Record<string, string> = { idle: 'không ai dùng 20 phút', update: 'chờ bản cập nhật', reset: 'vừa đặt lại', restart: 'đang khởi động lại', admin: 'người quản trị tắt', lost: 'mất kết nối' }
const CLOSE_MIN = 10

function stateOf(m: Machine): { text: string; dot: '' | 'sleep' | 'warn' } {
  if (m.state === 'running') return { text: `Đang chạy · ${m.screens.length ? `${m.screens.length} bot đang mở trình duyệt` : 'chưa mở trình duyệt'}`, dot: '' }
  if (m.state === 'starting') return { text: 'Đang khởi động', dot: 'warn' }
  if (m.state === 'error') return { text: 'Lỗi · máy sẽ thử lại khi bot cần', dot: 'warn' }
  const why = m.stoppedReason ? SLEEP[m.stoppedReason] : 'chưa bật lần nào'
  return { text: `Đang ngủ${why ? ` · ${why}` : ''}`, dot: 'sleep' }
}

function idle(ms: number) {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return <>vừa xong</>
  return <>{min} phút{min < CLOSE_MIN && <span className="faint small"> · đóng sau {CLOSE_MIN - min} phút</span>}</>
}

/** Cài đặt → Máy tính (bản vẽ 2D, 2E): máy sandbox, máy ngoài, bot dùng máy nào, loại máy space cho phép. */
export function Computers() {
  const rpc = useRpc(); const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const sid = spaceId ?? spaces.data?.[0]?.id ?? null
  const ov = useQuery({ queryKey: ['computers', sid], queryFn: () => rpc.computer.overview({ spaceId: sid! }), enabled: !!sid, refetchInterval: 5000 })
  const [resetting, setResetting] = useState<Machine | null>(null)
  // Khối máy thu gọn mặc định để trang gọn; mở ra mới thấy RAM, màn đang mở và cảnh báo.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n })
  const refresh = () => qc.invalidateQueries({ queryKey: ['computers', sid] })
  const restart = useMutation({ mutationFn: (computerId: string) => rpc.computer.restart({ computerId }), onSettled: refresh })
  const dv = useQuery({ queryKey: ['devices', sid], queryFn: () => rpc.computer.devices({ spaceId: sid! }), enabled: !!sid, refetchInterval: 5000 })
  const [pairing, setPairing] = useState(false)
  const [revoking, setRevoking] = useState<Device | null>(null)
  const refreshDv = () => qc.invalidateQueries({ queryKey: ['devices', sid] })
  const setKind = useMutation({ mutationFn: (v: { botId: string; kind: 'team' | 'private' }) => rpc.computer.setKind(v), onSettled: refresh })
  const devAct = useMutation({ mutationFn: (v: { op: 'pause' | 'resume'; computerId: string }) => rpc.computer[v.op]({ computerId: v.computerId }), onSettled: refreshDv })
  const policy = useMutation({ mutationFn: (v: { allowDevice?: boolean; allowRemote?: boolean }) => rpc.computer.spacePolicy.set({ spaceId: sid!, ...v }), onSettled: refreshDv })
  /** Chọn máy cho bot: Máy chung/Máy riêng (sandbox) hoặc id máy ngoài; chủ máy chọn Mac cho bot người khác thì chia sẻ trước. */
  const choose = useMutation({
    mutationFn: async (v: { bot: Overview['bots'][number]; value: string; mode: Mode }) => {
      const { bot: b, value, mode } = v
      if (value === 'team' || value === 'private') {
        if (b.computerId) await rpc.computer.setBotMachine({ botId: b.id, computerId: null, offlineMode: mode })
        if (b.computerKind !== value) await rpc.computer.setKind({ botId: b.id, kind: value })
        return
      }
      const d = dv.data?.devices.find((x) => x.id === value)
      if (d?.target === 'device' && d.mine && b.ownerId !== me && !d.sharedBotIds.includes(b.id)) await rpc.computer.share({ computerId: d.id, botId: b.id, on: true })
      await rpc.computer.setBotMachine({ botId: b.id, computerId: value, offlineMode: mode })
    },
    onSettled: () => { void refresh(); void refreshDv() },
  })
  const meQ = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const me = meQ.data?.user.id
  const o = ov.data
  const bot = (id: string | null) => o?.bots.find((b) => b.id === id)
  // Bot lưu trữ chỉ để đặt tên (máy riêng, luật); bảng chọn máy và danh sách chia sẻ chỉ có bot đang dùng.
  const liveBots = o?.bots.filter((b) => !b.archived) ?? []
  const nameOf = (m: Machine) => (m.kind === 'team' ? `Máy chung · ${o!.spaceName}` : `Máy riêng · ${bot(m.botId)?.name ?? 'bot đã xoá'}`)
  const err = (restart.error ?? setKind.error ?? devAct.error ?? policy.error ?? choose.error) as Error | null
  const d = dv.data
  const devName = (id: string) => d?.devices.find((x) => x.id === id)?.name
  /** Máy ngoài bot được chọn: máy đang gán, Mac của mình (bot của mình hoặc người khác thì chia sẻ), Mac đã chia sẻ, VPS khi là admin. */
  const usable = (b: Overview['bots'][number]) => (d?.devices ?? []).filter((x) => x.id === b.computerId || (x.target === 'device'
    ? (x.mine || x.sharedBotIds.includes(b.id)) && (d!.policy.allowDevice) : d!.canManage && d!.policy.allowRemote))
  const canPairDevice = !!d?.policy.allowDevice, canPairRemote = !!d && d.policy.allowRemote && d.canManage
  return (
    <section className="cmp">
      <header className="cmp-head">
        <div>
          <h2>Máy tính</h2>
          <p className="sum">Bot dùng máy để duyệt web, chạy lệnh và giữ tệp. Máy tự ngủ sau 20 phút không ai dùng và tự thức khi bot cần.</p>
        </div>
        {o && o.ram.totalMb > 0 && (
          <div className="cmp-cap">
            <span className="faint small">RAM server dành cho máy</span>
            <span><b>{gb(o.ram.usedMb)} GB</b> <span className="muted">/ {gb(o.ram.totalMb)} GB</span></span>
            <span className="cmp-bar"><i style={{ width: `${Math.min(100, (o.ram.usedMb / o.ram.totalMb) * 100)}%` }} /></span>
          </div>
        )}
      </header>
      {(spaces.data?.length ?? 0) > 1 && (
        <div className="field"><label htmlFor="cmp-space">Space</label>
          <select id="cmp-space" value={sid ?? ''} onChange={(e) => setSpaceId(e.target.value)}>
            {spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></div>
      )}
      {(spaces.isPending || ov.isLoading) && <p className="kn-empty">Đang tải…</p>}
      <section className="cmp-sec" aria-labelledby="cmp-sb-h">
      <div className="cmp-sechead"><div><h3 id="cmp-sb-h">Máy sandbox</h3><p className="sum">Chạy trên server aris, tự ngủ khi rảnh.</p></div></div>
      {o && o.machines.length === 0 && <p className="sum">Space này chưa có máy. Máy được tạo khi bot dùng lần đầu.</p>}
      {o?.machines.map((m) => {
        const st = stateOf(m); const b = bot(m.botId); const name = nameOf(m)
        const asleep = m.state === 'stopped'
        const shown = open.has(m.id)
        return (
          <article className="cmp-mach" key={m.id} aria-label={name}>
            <div className="cmp-mhead">
              {m.kind === 'private' && b && <Mascot id={b.mascot} size={32} />}
              <div className="cmp-title">
                <h3><button type="button" className="cmp-toggle" aria-expanded={shown} aria-controls={`cmp-body-${m.id}`} onClick={() => toggle(m.id)}>
                  <Icon name="chevron" />{name}</button></h3>
                <div className="cmp-state"><span className={`dot ${st.dot}`} />{st.text}{!shown && m.memMb != null && <span className="faint"> · {m.memMb} MB</span>}</div>
              </div>
              {m.canManage && (
                <div className="cmp-acts">
                  <button type="button" className="cmp-btn" disabled={restart.isPending || m.state === 'starting'} onClick={() => restart.mutate(m.id)}>
                    <Icon name={asleep ? 'power' : 'restart'} />{asleep ? 'Đánh thức' : 'Khởi động lại'}</button>
                  <button type="button" className="cmp-btn danger" onClick={() => setResetting(m)}>Đặt lại…</button>
                </div>
              )}
            </div>
            {shown && <div id={`cmp-body-${m.id}`}>
            <dl className="cmp-stats">
              <div><dt>RAM đang dùng</dt><dd>{m.memMb != null ? <>{m.memMb} MB{m.ramMb ? <span className="faint"> / {mb(m.ramMb)}</span> : null}</> : '0 MB'}</dd></div>
              <div><dt>Dùng lần cuối</dt><dd>{hhmm(m.lastActiveAt)}</dd></div>
              <div><dt>Mạng</dt><dd>Chỉ web công khai</dd></div>
            </dl>
            {m.screens.length > 0 && (
              <table className="cmp-table">
                <thead><tr><th>Trình duyệt đang mở</th><th className="r">Rảnh</th></tr></thead>
                <tbody>{m.screens.map((s) => {
                  const sb = bot(s.botId)
                  return <tr key={s.botId}><td><span className="cmp-who"><Mascot id={sb?.mascot ?? 'aris'} size={24} />{sb?.name ?? 'Bot khác'}</span></td><td className="r">{idle(s.lastActiveMs)}</td></tr>
                })}</tbody>
              </table>
            )}
            {m.chromiumSandbox === false && (
              <p className="cmp-note"><Icon name="warn" /><span>Server này không cho Chromium chạy có sandbox, nên máy đang chạy ở chế độ dự phòng. Báo người quản trị server để bật user namespace.</span></p>
            )}
            </div>}
          </article>
        )
      })}
      </section>
      {d && (
        <section className="cmp-sec" aria-labelledby="cmp-ex-h">
          <div className="cmp-sechead">
            <div><h3 id="cmp-ex-h">Máy ngoài</h3><p className="sum">Mac của thành viên và VPS. Không tốn RAM của server aris.</p></div>
            {(canPairDevice || canPairRemote) && <button type="button" className="btn-primary" onClick={() => setPairing(true)}><Icon name="plus" />Ghép máy mới</button>}
          </div>
          {d.devices.length === 0 && <p className="sum">{canPairDevice || canPairRemote ? 'Chưa có máy ngoài nào.' : 'Space chưa cho phép máy ngoài. Owner hoặc admin bật ở mục Cho phép trong space.'}</p>}
          {d.devices.map((x) => (
            <DeviceBox key={x.id} d={x} bots={o?.bots ?? []} me={me} open={open.has(x.id)} onToggle={() => toggle(x.id)} busy={devAct.isPending}
              onPause={() => devAct.mutate({ op: x.paused ? 'resume' : 'pause', computerId: x.id })} onRevoke={() => setRevoking(x)} />
          ))}
        </section>
      )}
      {o && liveBots.length > 0 && (
        <section className="cmp-bots" aria-labelledby="cmp-bots-h">
          <h3 id="cmp-bots-h">Bot dùng máy nào</h3>
          <p className="sum">Máy chung dùng cho cả space, máy riêng chỉ một bot dùng. Khi máy ngoài mất kết nối, bot làm theo lựa chọn ở cột cuối.</p>
          <div className="cmp-mach">
            <div className="cmp-botrow head" aria-hidden="true"><span>Bot</span><span>Máy</span><span>Khi máy mất kết nối</span></div>
            {liveBots.map((b) => {
              const value = b.computerId ?? b.computerKind
              const mode = b.offlineMode as Mode
              const off = !b.canManage || choose.isPending || setKind.isPending
              return (
                <div className="cmp-botrow" key={b.id}>
                  <span className="cmp-who"><Mascot id={b.mascot} size={24} />{b.name}</span>
                  <select aria-label={`Máy của ${b.name}`} value={value} disabled={off} onChange={(e) => choose.mutate({ bot: b, value: e.target.value, mode })}>
                    <option value="team">Máy chung</option>
                    <option value="private">Máy riêng</option>
                    {usable(b).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    {b.computerId && !usable(b).length && <option value={b.computerId}>{devName(b.computerId) ?? 'Máy ngoài'}</option>}
                  </select>
                  {b.computerId ? (
                    <select aria-label={`Khi máy của ${b.name} mất kết nối`} value={mode} disabled={off} onChange={(e) => choose.mutate({ bot: b, value: b.computerId!, mode: e.target.value as Mode })}>
                      {(Object.keys(MODE_LABEL) as Mode[]).map((k) => <option key={k} value={k}>{MODE_LABEL[k]}</option>)}
                    </select>
                  ) : <span className="faint small">Máy sandbox luôn sẵn</span>}
                </div>
              )
            })}
            <p className="cmp-note"><Icon name="warn" /><span>Đổi máy thì bot bắt đầu trên máy kia. Cookie và tệp ở máy cũ không chuyển sang.</span></p>
          </div>
        </section>
      )}
      {d && (
        <section className="cmp-sec" aria-labelledby="cmp-pol-h">
          <div className="cmp-sechead"><div><h3 id="cmp-pol-h">Cho phép trong space</h3><p className="sum">Chỉ owner và admin đổi được. Tắt thì mọi máy loại đó bị ngắt ngay.</p></div></div>
          <div className="cmp-mach">
            {([['allowDevice', 'monitor', 'Mac của thành viên', 'Thành viên tự ghép Mac của mình cho bot của họ.', 'Cho phép Mac của thành viên'],
              ['allowRemote', 'server', 'VPS', 'Owner và admin ghép VPS dùng chung cho space.', 'Cho phép VPS']] as const).map(([k, ic, t, sub, aria]) => (
              <div className="cmp-switchrow" key={k}>
                <Icon name={ic} />
                <div><b>{t}</b><span className="muted">{sub}</span></div>
                <button type="button" className="cmp-sw" role="switch" aria-checked={d.policy[k]} aria-label={aria} disabled={!d.canManage || policy.isPending}
                  onClick={() => policy.mutate({ [k]: !d.policy[k] })} />
              </div>
            ))}
          </div>
        </section>
      )}
      {err && <p className="form-error" role="alert">{err.message}</p>}
      {pairing && sid && <PairDialog spaceId={sid} canDevice={canPairDevice} canRemote={canPairRemote} knownIds={d?.devices.map((x) => x.id) ?? []}
        onClose={() => { setPairing(false); void refreshDv() }} />}
      {revoking && <RevokeDialog device={revoking} onClose={() => setRevoking(null)} onDone={() => { setRevoking(null); void refreshDv(); void refresh() }} />}
      {resetting && o && (
        <ResetDialog machine={resetting} want={resetting.kind === 'team' ? o.spaceName : bot(resetting.botId)?.name ?? ''} mascot={bot(resetting.botId)?.mascot}
          title={resetting.kind === 'team' ? `Đặt lại máy chung của ${o.spaceName}?` : `Đặt lại máy riêng của ${bot(resetting.botId)?.name ?? 'bot'}?`}
          onClose={() => setResetting(null)} onDone={() => { setResetting(null); void refresh() }} />
      )}
    </section>
  )
}

function ResetDialog({ machine, want, mascot, title, onClose, onDone }: { machine: Machine; want: string; mascot?: string; title: string; onClose: () => void; onDone: () => void }) {
  const rpc = useRpc()
  const [typed, setTyped] = useState('')
  const reset = useMutation({ mutationFn: () => rpc.computer.reset({ computerId: machine.id, confirm: typed.trim() }), onSuccess: onDone })
  return (
    <div className="cmp-overlay">
      <form className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cmp-r-h" onSubmit={(e) => { e.preventDefault(); if (typed.trim() === want) reset.mutate() }}>
        {mascot && <Mascot id={mascot} size={40} />}
        <h2 id="cmp-r-h">{title}</h2>
        <p className="muted">Máy sẽ như mới. Không hoàn tác được.</p>
        <ul>
          <li>Xoá cookie, các trang đã đăng nhập và tệp trong máy.</li>
          <li>Giữ nguyên bí mật đã lưu và lịch sử thao tác.</li>
        </ul>
        <label>
          <span>Gõ <b>{want}</b> để xác nhận</span>
          <input ref={(el) => el?.focus()} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>
        {reset.error && <p className="form-error" role="alert">{(reset.error as Error).message}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={typed.trim() !== want || reset.isPending}>Đặt lại máy</button>
        </div>
      </form>
    </div>
  )
}

function deviceState(x: Device): { text: string; dot: '' | 'sleep' | 'warn' } {
  if (x.paused) return { text: 'Đã ngắt', dot: 'warn' }
  if (x.online) return { text: 'Đang nối', dot: '' }
  return { text: x.lastActiveAt ? `Mất kết nối từ ${hhmm(x.lastActiveAt)}` : 'Chưa nối lần nào', dot: 'sleep' }
}

/** Một máy ngoài: thu gọn mặc định; mở ra thấy thư mục, hệ điều hành, chia sẻ và luật đã cho phép. */
const agentLine = (c: Device['agents'][number]) => {
  const name = AGENT_NAMES[c.agent]
  const v = c.version ? `${name} ${c.version}` : name
  const plan = agentPlan(c)
  return plan ? `${v} · ${plan} · đã đăng nhập` : `${v} · chưa đăng nhập`
}

function DeviceBox({ d, bots, me, open, onToggle, onPause, onRevoke, busy }: {
  d: Device; bots: Overview['bots']; me?: string; open: boolean; busy: boolean; onToggle: () => void; onPause: () => void; onRevoke: () => void
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const st = deviceState(d)
  const nameOf = (id: string) => bots.find((b) => b.id === id)
  const users = d.usedBy.map((id) => nameOf(id)?.name).filter(Boolean)
  const owner = d.target === 'remote' ? 'của space' : d.mine ? 'của bạn' : `của ${d.ownerName ?? 'thành viên'}`
  const tail = d.paused ? 'máy nối lại sẽ bị từ chối' : users.length ? `${users.join(', ')} đang dùng` : 'chưa bot nào dùng'
  const rules = useQuery({ queryKey: ['rules', d.id], queryFn: () => rpc.computer.rules({ computerId: d.id }), enabled: open && d.canManage })
  const del = useMutation({ mutationFn: (ruleId: string) => rpc.computer.deleteRule({ ruleId }), onSettled: () => qc.invalidateQueries({ queryKey: ['rules', d.id] }) })
  const share = useMutation({ mutationFn: (v: { botId: string; on: boolean }) => rpc.computer.share({ computerId: d.id, ...v }), onSettled: () => qc.invalidateQueries({ queryKey: ['devices'] }) })
  const others = d.target === 'device' && d.mine ? bots.filter((b) => b.ownerId !== me && !b.archived) : []
  return (
    <article className="cmp-mach" aria-label={d.name}>
      <div className="cmp-mhead">
        <div className="cmp-title">
          <h3><button type="button" className="cmp-toggle" aria-expanded={open} aria-controls={`cmp-body-${d.id}`} onClick={onToggle}><Icon name="chevron" />{d.name}</button></h3>
          <div className="cmp-state"><span className={`dot ${st.dot}`} /><span>{st.text}<span className="faint"> · {d.target === 'remote' ? 'VPS' : 'Mac'} · {owner} · {tail}</span></span></div>
          {!!d.agents?.length && (d.agents.some((c) => c.found)
            ? d.agents.filter((c) => c.found).sort(byAgent).map((c) => <div key={c.agent} className="cmp-state faint">{agentLine(c)}</div>)
            : <div className="cmp-state faint">Chưa thấy CLI nào</div>)}
        </div>
        {d.canManage && (
          <div className="cmp-acts">
            <button type="button" className="cmp-btn" disabled={busy} onClick={onPause}>{d.paused ? 'Cho phép lại' : <><Icon name="pause" />Ngắt máy</>}</button>
            {!d.paused && <button type="button" className="cmp-btn danger" onClick={onRevoke}>Gỡ máy…</button>}
          </div>
        )}
      </div>
      {open && <div id={`cmp-body-${d.id}`}>
        <dl className="cmp-stats">
          <div><dt>Thư mục làm việc</dt><dd className="mono">{d.root ?? (d.target === 'device' ? '~/aris' : '$HOME')}</dd></div>
          <div><dt>Hệ điều hành</dt><dd>{OS_LABEL[d.os] ?? d.os} · {d.arch}</dd></div>
          <div><dt>Ghép lúc</dt><dd>{dm(d.pairedAt)} · {hhmm(d.pairedAt)}</dd></div>
        </dl>
        {others.length > 0 && (
          <div className="cmp-share">
            <span className="faint small">Chia sẻ cho bot của người khác</span>
            {others.map((b) => (
              <label key={b.id} className="cmp-who"><input type="checkbox" checked={d.sharedBotIds.includes(b.id)} disabled={share.isPending} onChange={(e) => share.mutate({ botId: b.id, on: e.target.checked })} />
                <Mascot id={b.mascot} size={20} />{b.name}</label>
            ))}
          </div>
        )}
        {d.canManage && (<>
          <p className="cmp-rules-h">Luôn cho phép</p>
          {rules.data?.length === 0 && <p className="cmp-rule faint small">Chưa có luật nào. Mọi lệnh đều chờ duyệt.</p>}
          {rules.data?.map((r) => {
            const b = nameOf(r.botId)
            return (
              <div className="cmp-rule" key={r.id}>
                <span className="muted">{KIND_LABEL[r.kind] ?? r.kind}</span>
                <span className="mono">{r.pattern}</span>
                <span className="cmp-by faint small">{b?.name ?? 'Bot đã xoá'} · {r.createdBy === me ? 'bạn' : r.createdByName} cho phép {hhmm(r.createdAt)}</span>
                <button type="button" className="cmp-x" aria-label="Xoá luật" disabled={del.isPending} onClick={() => del.mutate(r.id)}><Icon name="x" /></button>
              </div>
            )
          })}
        </>)}
      </div>}
    </article>
  )
}

function RevokeDialog({ device, onClose, onDone }: { device: Device; onClose: () => void; onDone: () => void }) {
  const rpc = useRpc()
  const go = useMutation({ mutationFn: () => rpc.computer.revoke({ computerId: device.id }), onSuccess: onDone })
  return (
    <div className="cmp-overlay">
      <div className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cmp-v-h">
        <h2 id="cmp-v-h">Gỡ {device.name}?</h2>
        <p className="muted">Máy bị ngắt ngay và không nối lại được nữa. Muốn dùng lại thì ghép đôi lại từ đầu.</p>
        <ul>
          <li>Bot đang dùng máy này quay về máy sandbox.</li>
          <li>Tệp trên máy vẫn còn nguyên, aris không xoá gì trên máy.</li>
        </ul>
        {go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="button" className="cmp-btn danger" disabled={go.isPending} onClick={() => go.mutate()}>Gỡ máy</button>
        </div>
      </div>
    </div>
  )
}
