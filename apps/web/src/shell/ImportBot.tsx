import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BOT_FILE_MAX_BYTES, type BotFileT, parseBotFile } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

type Preview = Awaited<ReturnType<Rpc['bots']['importPreview']>>
type Part = 'instructions' | 'models' | 'skills' | 'routines' | 'memory'
type Picked = { name: string; size: number; text: string; file: BotFileT }
type Done = { botId: string; name: string; lines: string[] }

const NONE = 'none'
const DEFAULT_PICK: Record<Part, boolean> = { instructions: true, models: true, skills: true, routines: true, memory: false }
const day = (iso: string) => new Date(iso).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })
const kb = (bytes: number) => Math.max(1, Math.round(bytes / 1024))
const noDot = (s: string) => s.replace(/\.+$/, '')

/**
 * Hộp Nhập bot từ tệp (bản vẽ 4D màn `import`, `review`). Bước 1 đọc tệp ở trình duyệt, kiểm cỡ và định dạng rồi mới gửi;
 * bước 2 chọn phần muốn lấy. Xong thì onDone(id bot mới); tên đổi hay ghi chú bị bỏ thì báo qua onNotice.
 * Có lịch bị bỏ thì hộp ở lại kể ra, nút "Mở {tên}" mới gọi onDone.
 */
export function ImportBot({ spaces, defaultSpaceId, onClose, onDone, onNotice }: {
  spaces: Array<{ id: string; name: string }>; defaultSpaceId: string; onClose: () => void; onDone: (botId: string) => void
  /** Một dòng ngắn sau khi nhập, hiện ở chỗ thông báo của Shell. */
  onNotice?: (text: string) => void
}) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [spaceId, setSpaceId] = useState(defaultSpaceId)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [pick, setPick] = useState(DEFAULT_PICK)
  const [modelPick, setModelPick] = useState<Record<string, string>>({})
  const [skillPick, setSkillPick] = useState<Record<string, 'use' | 'new'>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const stepRef = useRef<HTMLSpanElement>(null)
  // Mỗi lần chọn tệp tăng số này; lần đọc nào xong mà không còn là lần mới nhất thì bỏ.
  const readSeq = useRef(0)
  const spaceName = spaces.find((s) => s.id === spaceId)?.name ?? ''

  // Tab đi vòng trong hộp, Esc đóng (trừ lúc đang gửi), đóng thì trả focus về nút "+" ở sidebar.
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { inputRef.current?.focus() }, [])
  // Sang bước 2 thì đưa focus lên dòng bước, để trình đọc màn hình đọc từ đầu bước mới.
  const atStep2 = !!preview && !done
  useEffect(() => { if (atStep2) stepRef.current?.focus() }, [atStep2])

  const read = async (f: File | undefined) => {
    if (!f) return
    const seq = ++readSeq.current
    setError(null); setPicked(null); setPreview(null)
    if (f.size > BOT_FILE_MAX_BYTES) { setError('Tệp quá 1 MB.'); return }
    let text: string
    try { text = await f.text() } catch {
      if (seq === readSeq.current) setError('Không đọc được tệp.')
      return
    }
    if (seq !== readSeq.current) return
    const r = parseBotFile(text)
    if (!r.ok) { setError(r.error); return }
    setPicked({ name: f.name, size: f.size, text, file: r.file })
  }

  const next = async () => {
    if (!picked || busy) return
    setError(null); setBusy(true)
    try {
      const p = await rpc.bots.importPreview({ spaceId, file: picked.text })
      setPick(DEFAULT_PICK)
      setModelPick(Object.fromEntries(p.models.filter((m) => !m.match).map((m) => [m.key, p.available.length ? '0' : NONE])))
      setSkillPick(Object.fromEntries(p.skills.filter((s) => s.existingId).map((s) => [s.name, 'use' as const])))
      setPreview(p)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const submit = async () => {
    if (!picked || !preview || busy) return
    setError(null); setBusy(true)
    try {
      // Bỏ tick Model thì không chọn model thay nào.
      const modelMap = !pick.models ? {} : Object.fromEntries(preview.models.filter((m) => !m.match).map((m) => {
        const a = modelPick[m.key] === NONE ? undefined : preview.available[Number(modelPick[m.key])]
        return [m.key, a ? { credentialId: a.credentialId, modelId: a.modelId } : null]
      }))
      const r = await rpc.bots.import({ spaceId, file: picked.text, pick, modelMap, skillMode: skillPick })
      const lines = [
        preview.name !== preview.bot.name && `Đã nhập với tên ${preview.name}.`,
        r.skippedMemory > 0 && `Đã bỏ ${r.skippedMemory} ghi chú không hợp lệ.`,
      ].filter((x): x is string => !!x)
      if (r.skippedRoutines.length) {
        void qc.invalidateQueries({ queryKey: ['bots'] })
        setDone({ botId: r.botId, name: preview.name, lines: [`Đã bỏ ${r.skippedRoutines.length} lịch không hợp lệ: ${r.skippedRoutines.join(', ')}.`, ...lines] })
        setBusy(false)
        return
      }
      if (lines.length) onNotice?.(lines.join(' '))
      onDone(r.botId)
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  const step = done ? 'Đã nhập' : preview ? 'Bước 2 / 2 · Chọn phần muốn lấy' : 'Bước 1 / 2'
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng imp" role="dialog" aria-modal="true" aria-labelledby="imp-title"
        onSubmit={(e) => { e.preventDefault(); if (done) onDone(done.botId); else if (preview) void submit(); else void next() }}>
        <div className="ng-head"><h2 id="imp-title">Nhập bot từ tệp</h2><span ref={stepRef} className="imp-step" tabIndex={-1}>{step}</span>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>

        {done ? <>
          <div className="imp-who"><Mascot id={preview!.bot.mascot} size={34} /><b>{done.name}</b></div>
          <div className="imp-done" role="status">{done.lines.map((l) => <p key={l}>{l}</p>)}</div>
          <div className="ng-foot"><button type="submit" className="btn-primary">{`Mở ${done.name}`}</button></div>
        </> : preview ? <>
          <div className="imp-who"><Mascot id={preview.bot.mascot} size={34} />
            <span><b>{preview.name}</b><span>{[preview.bot.description, `vào ${spaceName}`].filter(Boolean).join(' · ')}</span></span></div>
          {hasParts(preview) && <div className="imp-list">
            {preview.instructions.chars > 0 && <Row part="instructions" title="Chỉ dẫn" sub={`${preview.instructions.chars.toLocaleString('vi-VN')} ký tự`} pick={pick} setPick={setPick} />}
            {preview.models.length > 0 && <Row part="models" title="Model" sub={preview.models.map((m) => m.model).join(', ')} pick={pick} setPick={setPick}>
              {preview.models.filter((m) => !m.match).map((m) => (
                <Warn key={m.key} text={`Space chưa có ${m.model}. Dùng thay bằng`}>
                  <select aria-label={`Model thay cho ${m.model}`} value={modelPick[m.key] ?? NONE} onChange={(e) => setModelPick({ ...modelPick, [m.key]: e.target.value })}>
                    {preview.available.map((a, i) => <option key={`${a.credentialId}/${a.modelId}`} value={String(i)}>{a.label}</option>)}
                    <option value={NONE}>Không dùng</option>
                  </select>
                </Warn>
              ))}
            </Row>}
            {preview.skills.length > 0 && <Row part="skills" title="Skill" sub={preview.skills.map((s) => s.name).join(', ')} pick={pick} setPick={setPick}>
              {preview.skills.filter((s) => s.existingId).map((s) => (
                <Warn key={s.name} text={`Space đã có skill "${s.name}". Dùng skill có sẵn`}>
                  <select aria-label={`Skill ${s.name}`} value={skillPick[s.name] ?? 'use'} onChange={(e) => setSkillPick({ ...skillPick, [s.name]: e.target.value as 'use' | 'new' })}>
                    <option value="use">Dùng có sẵn</option>
                    <option value="new">{`Tạo bản mới ${s.newName}`}</option>
                  </select>
                </Warn>
              ))}
            </Row>}
            {preview.routines.length > 0 && <Row part="routines" title="Lịch tự động" sub={`${preview.routines.filter((r) => !r.error).length} lịch, vào ở trạng thái tạm dừng`} pick={pick} setPick={setPick}>
              {preview.routines.map((r) => r.error
                ? <Warn key={r.name} text={`Lịch "${r.name}" sẽ bị bỏ qua: ${noDot(r.error)}.`} />
                : r.warning ? <Warn key={r.name} text={`Lịch "${r.name}": ${r.warning}`} /> : null)}
            </Row>}
            {preview.memory.count > 0 && <Row part="memory" title="Ghi chú riêng" sub={`${preview.memory.count} ghi chú`} pick={pick} setPick={setPick}>
              {preview.memory.skipped > 0 && <Warn text={`${preview.memory.skipped} ghi chú không nhập được (trống, nhiều dòng hoặc quá dài) sẽ bị bỏ qua.`} />}
            </Row>}
          </div>}
          <p className="ng-note">Tệp không có bí mật hay khoá API. Lịch tự động vào ở trạng thái tạm dừng.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={() => { setPreview(null); setError(null) }}>Quay lại</button>
            <button type="submit" className="btn-primary" disabled={busy}>Nhập bot</button>
          </div>
        </> : <>
          <fieldset className={over ? 'imp-drop over' : 'imp-drop'} aria-label="Thả tệp bot"
            onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]) }}>
            <Icon name="upload" />
            <span className="imp-drop-h">Kéo tệp .aris.json vào đây</span>
            <span className="imp-drop-sub">hoặc <label className="imp-pick">chọn tệp<input ref={inputRef} type="file" className="visually-hidden" accept=".json,application/json" aria-label="Chọn tệp bot"
              onChange={(e) => { void read(e.target.files?.[0]); e.target.value = '' }} /></label> · tối đa 1 MB</span>
          </fieldset>
          {picked && (
            <div className="imp-file"><Icon name="file" />
              <span><b>{picked.name}</b><span>{`Bot ${picked.file.bot.name} · export ${day(picked.file.exportedAt)} · ${kb(picked.size)} KB`}</span></span>
              <span className="imp-ok"><Icon name="check" /></span></div>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="field imp-space"><label htmlFor="imp-space">Đưa vào space</label>
            <select id="imp-space" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></div>
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
            <button type="submit" className="btn-primary" disabled={!picked || busy}>Tiếp</button>
          </div>
        </>}
      </form>
    </div>
  )
}

const hasParts = (p: Preview) => p.instructions.chars > 0 || p.models.length > 0 || p.skills.length > 0 || p.routines.length > 0 || p.memory.count > 0

/** Một dòng tick của bước 2; cảnh báo bên trong chỉ hiện khi đang tick. */
function Row({ part, title, sub, pick, setPick, children }: {
  part: Part; title: string; sub: string; pick: Record<Part, boolean>; setPick: (p: Record<Part, boolean>) => void; children?: ReactNode
}) {
  return (
    <div className="imp-row">
      <label className="imp-row-h"><input type="checkbox" aria-label={title} checked={pick[part]} onChange={(e) => setPick({ ...pick, [part]: e.target.checked })} />
        <span className="imp-title">{title}</span><span className="imp-sub">{sub}</span></label>
      {pick[part] && children}
    </div>
  )
}

function Warn({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="imp-warn"><Icon name="warn" /><span>{text}</span>{children}</div>
}
