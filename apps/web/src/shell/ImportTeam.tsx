import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { githubRawUrl, parseTeamFile, TEAM_FILE_MAX_BYTES, type TeamFileData } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { fetchGithubText } from '../lib/github-text.ts'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

type Preview = Awaited<ReturnType<Rpc['teams']['importPreview']>>
type Result = Awaited<ReturnType<Rpc['teams']['import']>>
type Part = 'instructions' | 'models' | 'playbooks' | 'routines'
type Picked = { name: string; size: number; text: string; file: TeamFileData }

const NONE = 'none'
const COMMON = 'common'
const DEFAULT_PICK: Record<Part, boolean> = { instructions: true, models: true, playbooks: true, routines: true }
const kb = (bytes: number) => Math.max(1, Math.round(bytes / 1024))
const noDot = (s: string) => s.replace(/\.+$/, '')
const KIND_LABEL: Record<string, string> = { telegram: 'Telegram', zalo_personal: 'Zalo cá nhân', zalo_bot: 'Zalo bot', slack: 'Slack', lark: 'Lark', messenger: 'Messenger', instagram: 'Instagram', zalo_oa: 'Zalo OA', web_widget: 'Website', email: 'Email', google_gmail: 'Gmail', google_calendar: 'Google Calendar', google_drive: 'Google Drive', composio_app: 'Ứng dụng', mcp: 'Nguồn MCP', openapi: 'Nguồn OpenAPI', graphql: 'Nguồn GraphQL' }
const connTitle = (c: Preview['connections'][number]) => c.kind === 'composio_app' && c.app ? c.app.charAt(0).toUpperCase() + c.app.slice(1) : c.label ?? KIND_LABEL[c.kind] ?? c.kind

/** Việc còn lại sau khi tạo đội: kênh và kết nối chỉ khai, anh tự nối. */
export function todoOf(p: Preview): Array<{ key: string; text: string; have: boolean; to: 'channels' | 'connections' }> {
  return [
    ...p.channels.map((c, i) => ({ key: `c${i}`, to: 'channels' as const, have: c.have, text: c.have ? `Kênh ${KIND_LABEL[c.kind] ?? c.kind}: space đã có kênh cùng loại. Kiểm bot mặc định là ${c.defaultBot ?? 'bot anh chọn'}` : `Nối kênh ${KIND_LABEL[c.kind] ?? c.kind} "${c.name}"${c.defaultBot ? `, rồi chọn ${c.defaultBot} làm bot mặc định` : ''}` })),
    ...p.connections.map((c, i) => ({ key: `n${i}`, to: 'connections' as const, have: c.have, text: c.have ? `${connTitle(c)}: anh đã có kết nối. Cho ${c.bots.join(', ') || 'bot'} dùng ở phần Kết nối của bot khi cần` : `Nối ${connTitle(c)}${c.bots.length ? ` để ${c.bots.join(', ')} dùng được` : ''}${c.why ? ` (${c.why})` : ''}` })),
  ]
}

/**
 * Hộp Nhập đội từ tệp (bản vẽ NC10, các bảng 1 đến 3). Bước 1 chọn tệp .md hoặc dán đường dẫn GitHub, đọc và kiểm ở trình duyệt rồi mới gửi;
 * bước 2 xem lại toàn bộ (chưa tạo gì); bước 3 báo kết quả và việc còn lại. Xong thì onDone(id bot đầu tiên).
 */
export function ImportTeam({ spaces, defaultSpaceId, onClose, onDone, onNotice }: {
  spaces: Array<{ id: string; name: string }>; defaultSpaceId: string; onClose: () => void; onDone: (botId: string, groupId?: string) => void
  onNotice?: (text: string) => void
}) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [spaceId, setSpaceId] = useState(defaultSpaceId)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [github, setGithub] = useState('')
  const [loadingGh, setLoadingGh] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [pick, setPick] = useState(DEFAULT_PICK)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const [common, setCommon] = useState('0')
  const [modelPick, setModelPick] = useState<Record<string, string>>({})
  const [skillPick, setSkillPick] = useState<Record<string, 'use' | 'new'>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const stepRef = useRef<HTMLSpanElement>(null)
  const readSeq = useRef(0)
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  const spaceName = spaces.find((s) => s.id === spaceId)?.name ?? ''
  useEffect(() => { inputRef.current?.focus() }, [])
  const atStep2 = !!preview && !result
  useEffect(() => { if (atStep2) stepRef.current?.focus() }, [atStep2])

  const accept = (name: string, size: number, text: string) => {
    const r = parseTeamFile(text)
    if (!r.ok) { setError(r.error); return }
    setPicked({ name, size, text, file: r.file })
  }
  const read = async (f: File | undefined) => {
    if (!f) return
    const seq = ++readSeq.current
    setError(null); setPicked(null); setPreview(null)
    if (f.size > TEAM_FILE_MAX_BYTES) { setError('Tệp quá 1 MB.'); return }
    let text: string
    try { text = await f.text() } catch { if (seq === readSeq.current) setError('Không đọc được tệp.'); return }
    if (seq !== readSeq.current) return
    accept(f.name, f.size, text)
  }
  const loadGithub = async () => {
    if (loadingGh) return
    setError(null); setPicked(null); setPreview(null)
    const u = githubRawUrl(github)
    if (!u.ok) { setError(u.error); return }
    const seq = ++readSeq.current
    setLoadingGh(true)
    try {
      const text = await fetchGithubText(u.url)
      if (seq !== readSeq.current) return
      accept(u.url.split('/').pop() ?? 'doi.md', new TextEncoder().encode(text).length, text)
    } catch (e) { if (seq === readSeq.current) setError((e as Error).message) } finally { setLoadingGh(false) }
  }

  const unmatched = (p: Preview) => [...new Map(p.bots.flatMap((b) => b.models).filter((m) => !m.match).map((m) => [m.key, m])).values()]
  const next = async () => {
    if (!picked || busy) return
    setError(null); setBusy(true)
    try {
      const p = await rpc.teams.importPreview({ spaceId, file: picked.text })
      setPick(DEFAULT_PICK); setSkipped(new Set()); setOpened(new Set()); setCommon(p.available.length ? '0' : NONE)
      setModelPick({}); setSkillPick(Object.fromEntries(p.playbooks.filter((x) => x.existingId).map((x) => [x.name, 'use' as const])))
      setPreview(p)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const ref = (i: string, p: Preview) => (i === NONE ? null : p.available[Number(i)] ? { credentialId: p.available[Number(i)]!.credentialId, modelId: p.available[Number(i)]!.modelId } : null)
  const chosen = preview ? preview.bots.filter((b) => !skipped.has(b.declaredName)) : []
  const submit = async () => {
    if (!picked || !preview || busy || !chosen.length) return
    setError(null); setBusy(true)
    try {
      const modelMap: Record<string, { credentialId: string; modelId: string } | null> = {}
      if (pick.models) for (const m of unmatched(preview)) {
        const v = modelPick[m.key] ?? COMMON
        if (v !== COMMON) modelMap[m.key] = ref(v, preview)
      }
      const r = await rpc.teams.import({
        spaceId, file: picked.text, pick, modelMap, fallbackModel: pick.models ? ref(common, preview) : null, skillMode: skillPick, skipBots: [...skipped],
      })
      void qc.invalidateQueries({ queryKey: ['bots'] }); void qc.invalidateQueries({ queryKey: ['groups'] })
      setResult(r)
      const lines = [
        preview.bots.some((b) => !skipped.has(b.declaredName) && b.name !== b.declaredName) && 'Có bot được đổi tên vì space đã có tên đó.',
        r.skippedRoutines.length > 0 && `Đã bỏ ${r.skippedRoutines.length} lịch không hợp lệ.`,
      ].filter((x): x is string => !!x)
      if (lines.length) onNotice?.(lines.join(' '))
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const toggle = (set: Set<string>, key: string) => { const n = new Set(set); if (n.has(key)) n.delete(key); else n.add(key); return n }
  const step = result ? 'Đã tạo' : preview ? 'Bước 2 trên 2' : 'Bước 1 trên 2'
  const title = result ? `Đã tạo đội ${preview!.name}` : preview ? 'Xem lại đội trước khi tạo' : 'Nhập đội từ tệp'
  const summary = picked && `${picked.file.name} · ${picked.file.bots.length} bot · ${picked.file.groups.length} nhóm · ${picked.file.playbooks.length} playbook · ${picked.file.routines.length} lịch · ${kb(picked.size)} KB`
  const todo = preview ? todoOf(preview) : []
  const copyTodo = () => { void navigator.clipboard?.writeText(todo.filter((t) => !t.have).map((t) => `- ${t.text}`).join('\n')) }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng imp tm" role="dialog" aria-modal="true" aria-labelledby="tm-title"
        onSubmit={(e) => { e.preventDefault(); if (result) onDone(result.bots[0]?.botId ?? '', result.groups[0]?.groupId); else if (preview) void submit(); else void next() }}>
        <div className="ng-head"><h2 id="tm-title">{title}</h2><span ref={stepRef} className="imp-step" tabIndex={-1}>{step}</span>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>

        {result && preview ? <>
          <p className="ng-note">{`${result.bots.length} bot${result.groups.length ? ` và ${result.groups.length} nhóm` : ''} đã vào space ${spaceName}.`}{preview.bots.some((b) => !skipped.has(b.declaredName) && b.name !== b.declaredName) && ' Bot trùng tên đã được thêm số.'}{result.skippedRoutines.length > 0 && ` ${result.skippedRoutines.length} lịch bị bỏ vì không hợp lệ.`}{result.droppedGroups.length > 0 && ` Nhóm ${result.droppedGroups.join(', ')} không được tạo vì còn dưới 2 bot.`}</p>
          <Section title="Đã tạo"><div className="tm-box">{result.bots.map((b) => <div key={b.botId} className="tm-line"><span className="tm-grow">{b.name}</span></div>)}{result.groups.map((g) => <div key={g.groupId} className="tm-line"><span className="tm-grow">{`Nhóm ${g.name}`}</span></div>)}</div></Section>
          {preview.routines.some((r) => !r.error) && <Section title="Lịch đang tạm dừng"><div className="tm-box">{preview.routines.filter((r) => !r.error).map((r) => (
            <div key={`${r.bot}/${r.name}`} className="tm-line"><span className="tm-grow"><b>{`${r.name} · ${r.bot}`}</b><span className="tm-sub">{`${r.describe}. Bật ở trang Lịch tự động khi anh đã đọc kỹ.`}</span></span></div>))}</div></Section>}
          {todo.length > 0 && <Section title="Việc còn lại" hint="Đội chưa nhận được tin từ ngoài cho tới khi anh làm."><div className="tm-box">{todo.map((t) => (
            <div key={t.key} className="tm-line"><span className={t.have ? 'tm-dot ok' : 'tm-dot'} aria-hidden="true" /><span className="tm-grow">{t.text}</span></div>))}</div></Section>}
          <div className="ng-foot tm-foot2">
            {todo.length > 0 && <button type="button" className="btn-text" onClick={copyTodo}>Sao chép danh sách việc</button>}
            <button type="submit" className="btn-primary">{result.groups[0] ? `Mở nhóm ${result.groups[0].name}` : `Mở ${result.bots[0]?.name ?? 'bot'}`}</button>
          </div>
        </> : preview ? <>
          <div className="tm-sum"><b>{preview.name}</b><span>{`${preview.description ? `${preview.description} ` : ''}Vào space ${spaceName}.`}</span>
            <span className="tm-chips"><i>{`${preview.bots.length} bot`}</i><i>{`${preview.groups.length} nhóm`}</i><i>{`${preview.playbooks.length} playbook`}</i><i>{`${preview.routines.filter((r) => !r.error).length} lịch tạm dừng`}</i></span></div>
          <p className="tm-safe"><Icon name="check" /><span>Bot luôn ở chế độ Hỏi. Không kênh hay kết nối nào được tạo hoặc bật. Lịch vào ở trạng thái tạm dừng. Tệp không chứa khoá, hội thoại hay ghi chú.</span></p>

          <Section title="Bot" hint={`${chosen.length} trong ${preview.bots.length} được chọn`}>
            <div className="imp-list">{preview.bots.map((b) => {
              const lost = b.models.filter((m) => !m.match)
              return (
                <div key={b.declaredName} className="imp-row">
                  <div className="tm-line">
                    <label className="tm-pick"><input type="checkbox" aria-label={`Lấy bot ${b.name}`} checked={!skipped.has(b.declaredName)} onChange={() => setSkipped(toggle(skipped, b.declaredName))} /></label>
                    <Mascot id={b.mascot} size={30} />
                    <span className="tm-grow"><b>{b.name}</b><span className="tm-sub">{[b.description, b.playbooks.length ? `playbook ${b.playbooks.join(', ')}` : '', b.name !== b.declaredName ? 'đổi tên vì space đã có bot tên này' : ''].filter(Boolean).join(' · ') || 'Không có mô tả'}</span></span>
                    {b.models.length > 0 && <span className={lost.length ? 'tm-warn-t' : 'tm-ok-t'}>{lost.length ? 'Chưa có model' : 'Model khớp'}</span>}
                    <button type="button" className="tm-link" aria-expanded={opened.has(b.declaredName)} onClick={() => setOpened(toggle(opened, b.declaredName))}>Xem chỉ dẫn</button>
                  </div>
                  {opened.has(b.declaredName) && <div className="tm-text"><span>{`Chỉ dẫn · ${b.instructions.length.toLocaleString('vi-VN')} ký tự, toàn văn`}</span>{b.instructions || 'Bot này không có chỉ dẫn.'}</div>}
                  {!skipped.has(b.declaredName) && pick.models && lost.map((m) => (
                    <Warn key={m.key} text={`Space chưa có ${m.model} của ${m.provider}. Dùng thay bằng`}>
                      <select aria-label={`Model thay cho ${m.model}`} value={modelPick[m.key] ?? COMMON} onChange={(e) => setModelPick({ ...modelPick, [m.key]: e.target.value })}>
                        <option value={COMMON}>Theo model chung</option>
                        {preview.available.map((a, i) => <option key={`${a.credentialId}/${a.modelId}`} value={String(i)}>{a.label}</option>)}
                        <option value={NONE}>Không dùng</option>
                      </select>
                    </Warn>
                  ))}
                </div>
              )
            })}</div>
            {unmatched(preview).length > 0 && pick.models && (
              <label className="tm-common">
                <span>{`Model chung cho các bot chưa khớp (${unmatched(preview).length} model)`}</span>
                <select aria-label="Model chung" value={common} onChange={(e) => setCommon(e.target.value)}>
                  {preview.available.map((a, i) => <option key={`${a.credentialId}/${a.modelId}`} value={String(i)}>{a.label}</option>)}
                  <option value={NONE}>Không dùng</option>
                </select>
              </label>
            )}
          </Section>

          {preview.groups.length > 0 && <Section title="Nhóm"><div className="tm-box">{preview.groups.map((g) => {
            const left = g.members.filter((m) => !skipped.has(m))
            return <div key={g.name} className="tm-line"><span className="tm-grow"><b>{g.name}</b><span className="tm-sub">{left.length < 2 ? 'Còn dưới 2 bot nên nhóm sẽ không được tạo' : `${left.join(', ')}. ${left[0]} là bot chính`}</span></span></div>
          })}</div></Section>}

          {preview.playbooks.length > 0 && <Section title="Playbook"><div className="imp-list">{preview.playbooks.map((p) => (
            <div key={p.name} className="imp-row">
              <div className="tm-line">
                <span className="tm-grow"><b>{p.name}</b><span className="tm-sub">{[p.description, p.usedBy.length ? `gán cho ${p.usedBy.join(', ')}` : 'không gán cho bot nào, sẽ không tạo'].filter(Boolean).join(' · ')}</span></span>
                {p.usedBy.length > 0 && <i className="tm-pill">{p.existingId ? 'Đã có trong space' : 'Tạo mới'}</i>}
                <button type="button" className="tm-link" aria-expanded={opened.has(`pb:${p.name}`)} onClick={() => setOpened(toggle(opened, `pb:${p.name}`))}>Xem nội dung</button>
              </div>
              {opened.has(`pb:${p.name}`) && <div className="tm-text">{p.content}</div>}
              {p.existingId && p.usedBy.length > 0 && <Warn text={`Space đã có playbook "${p.name}". Dùng cái có sẵn`}>
                <select aria-label={`Playbook ${p.name}`} value={skillPick[p.name] ?? 'use'} onChange={(e) => setSkillPick({ ...skillPick, [p.name]: e.target.value as 'use' | 'new' })}>
                  <option value="use">Dùng có sẵn</option><option value="new">{`Tạo bản mới ${p.newName}`}</option>
                </select></Warn>}
            </div>))}</div></Section>}

          {preview.routines.length > 0 && <Section title="Lịch tự động"><div className="tm-box">{preview.routines.map((r) => (
            <div key={`${r.bot}/${r.name}`} className="tm-col"><div className="tm-line"><span className="tm-grow"><b>{`${r.name} · ${r.bot}`}</b><span className="tm-sub">{r.describe}</span></span><i className={r.error ? 'tm-pill bad' : 'tm-pill'}>{r.error ? 'Sẽ bị bỏ' : 'Tạm dừng'}</i></div>
              {r.error && <p className="tm-err">{`Lịch này sẽ bị bỏ qua: ${noDot(r.error)}. Các phần khác vẫn được tạo.`}</p>}
              {r.warning && <Warn text={r.warning} />}</div>))}</div></Section>}

          {preview.channels.length > 0 && <Section title="Kênh cần nối" hint="Không tạo gì. Anh nối sau."><div className="tm-box">{preview.channels.map((c) => (
            <div key={`${c.kind}/${c.name}`} className="tm-line"><span className="tm-grow"><b>{`${KIND_LABEL[c.kind] ?? c.kind} · ${c.name}`}</b><span className="tm-sub">{[c.defaultBot ? `Bot mặc định: ${c.defaultBot}` : '', c.note ?? ''].filter(Boolean).join('. ') || 'Không có ghi chú'}</span></span>
              <i className={c.have ? 'tm-pill ok' : 'tm-pill warn'}>{c.have ? 'Anh đã có' : 'Chưa có'}</i></div>))}</div></Section>}

          {preview.connections.length > 0 && <Section title="Kết nối cần có" hint="Không bật, không gán cho bot nào."><div className="tm-box">{preview.connections.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: danh sách tĩnh lấy từ tệp, không đổi thứ tự; hai kết nối cùng loại có thể trùng mọi trường
            <div key={`${c.kind}/${i}`} className="tm-line"><span className="tm-grow"><b>{connTitle(c)}</b><span className="tm-sub">{c.why ?? (c.bots.length ? `Cho ${c.bots.join(', ')}` : 'Không có ghi chú')}</span></span>
              <i className={c.have ? 'tm-pill ok' : 'tm-pill warn'}>{c.have ? 'Anh đã có' : 'Chưa có'}</i></div>))}</div></Section>}

          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={() => { setPreview(null); setError(null) }}>Quay lại</button>
            <button type="submit" className="btn-primary" disabled={busy || !chosen.length}>{busy ? 'Đang tạo đội…' : `Tạo đội (${chosen.length} bot)`}</button>
          </div>
        </> : <>
          <p className="ng-note">Một tệp .md mô tả cả đội: bot, nhóm, playbook, lịch tự động. Anh xem lại hết ở bước sau, chưa có gì được tạo.</p>
          <fieldset className={over ? 'imp-drop over' : 'imp-drop'} aria-label="Thả tệp đội"
            onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]) }}>
            <Icon name="upload" />
            <span className="imp-drop-h">Kéo tệp .md vào đây</span>
            <span className="imp-drop-sub">hoặc <label className="imp-pick">chọn tệp<input ref={inputRef} type="file" className="visually-hidden" accept=".md,text/markdown,text/plain" aria-label="Chọn tệp đội"
              onChange={(e) => { void read(e.target.files?.[0]); e.target.value = '' }} /></label> · tối đa 1 MB</span>
          </fieldset>
          <div className="tm-or"><span>hoặc dán đường dẫn GitHub công khai</span></div>
          <div className="tm-gh">
            <input type="text" aria-label="Đường dẫn GitHub" value={github} placeholder="https://github.com/…/blob/main/doi.md" onChange={(e) => setGithub(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void loadGithub() } }} />
            <button type="button" className="btn-text tm-gh-btn" disabled={!github.trim() || loadingGh} onClick={() => void loadGithub()}>{loadingGh ? 'Đang tải…' : 'Tải về'}</button>
          </div>
          <p className="tm-hint">Chỉ nhận github.com và raw.githubusercontent.com. Trình duyệt tải tệp, máy chủ aris không truy cập đường dẫn này.</p>
          {picked && <div className="imp-file"><Icon name="file" /><span><b>{picked.name}</b><span>{summary}</span></span><span className="imp-ok"><Icon name="check" /></span></div>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="field imp-space"><label htmlFor="tm-space">Đưa vào space</label>
            <select id="tm-space" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>{spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
            <button type="submit" className="btn-primary" disabled={!picked || busy}>Tiếp</button>
          </div>
        </>}
      </form>
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="tm-sec"><div className="tm-sec-h"><b>{title}</b>{hint && <span>{hint}</span>}</div>{children}</section>
}
function Warn({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="imp-warn"><Icon name="warn" /><span>{text}</span>{children}</div>
}
