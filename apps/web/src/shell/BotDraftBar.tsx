import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { BotSpec, DraftViewZ } from '@aris/contracts'
import type { z } from 'zod'
import { useRpc } from '../lib/rpc.ts'
import { fmtHm } from '../lib/time.ts'
import { ApplyDialog } from './ApplyDialog.tsx'
import { BotCompare } from './BotCompare.tsx'
import { SkillOverrideDialog } from './SkillOverrideDialog.tsx'
import { draftKey, versionsKey } from './bot-version-keys.ts'

export type Draft = z.infer<typeof DraftViewZ>

/** Hàm lưu ngay của ô nháp đang mở theo bot, để nơi khác (Chạy bộ thử, Áp dụng ở điện thoại) chờ lưu xong trước khi chạy. */
const flushers = new Map<string, () => Promise<boolean>>()
/** Trả false khi lần lưu lỗi (chữ chưa lưu vẫn được giữ để gửi lại); nơi gọi không nên đi tiếp. */
/** Bản vá chưa lưu của khung đã tháo (lần lưu lúc tháo lỗi): khung mới của bot nhận lại; trong lúc chưa có khung, flushDraft gửi lại. */
const orphans = new Map<string, Record<string, unknown>>()
/** Khung đang mở theo bot nhận bản vá mồ côi vừa lỗi (khoá nó đã sửa hoặc đã lưu thì giữ giá trị của nó). */
const adopters = new Map<string, (patch: Record<string, unknown>) => void>()
const dropOrphanKeys = (botId: string, keys: string[]) => {
  const o = orphans.get(botId); if (!o) return
  const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
  if (Object.keys(rest).length) orphans.set(botId, rest); else orphans.delete(botId)
}
export const flushDraft = (botId: string): Promise<boolean> => flushers.get(botId)?.() ?? Promise.resolve(true)
type Patch = Parameters<ReturnType<typeof useRpc>['bots']['draft']['update']>[0]['patch']
type Overrides = NonNullable<Parameters<ReturnType<typeof useRpc>['bots']['draft']['update']>[0]['skillOverrides']>

const MODES = [['ask', 'Hỏi'], ['risky', 'Chỉ việc rủi ro'], ['auto', 'Tự động'], ['never', 'Không hỏi']] as const
const SAVE_DELAY_MS = 800

/** Ô nào đã khác bản đang dùng, đọc từ nhãn thay đổi của bản xem trước (cùng nhãn với hộp Áp dụng). */
function changedSet(changes: string[]) {
  const has = (re: RegExp) => changes.some((c) => re.test(c))
  return {
    instructions: has(/^chỉ dẫn$/u), description: has(/^mô tả$/u), model: has(/^model$/u), mode: has(/^chế độ duyệt/u),
    skills: has(/skill/u), connections: has(/kết nối/u),
    skill: (name: string) => changes.includes(`nội dung skill ${name}`) || changes.includes(`thêm skill ${name}`),
  }
}

/** Nhãn "đã sửa" cạnh tên ô. */
const Edited = ({ on }: { on: boolean }) => (on ? <span className="dr-edited">đã sửa</span> : null)

/**
 * Ngăn bot ở chế độ nháp (bản vẽ màn 3, phần phải): dải "Đang sửa nháp" và các ô của nháp, lưu tự động.
 * Ô gõ chữ lưu sau 800 ms ngừng gõ; ô chọn, gỡ skill hay kết nối lưu ngay. Lỗi của máy chủ (skill, kết nối, bí mật) hiện ngay dải trên.
 */
export function BotDraftBar({ botId, botName, draft }: { botId: string; botName: string; draft: Draft }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [dialog, setDialog] = useState<null | 'apply' | 'compare'>(null)
  const [confirm, setConfirm] = useState(false)
  const [editSkill, setEditSkill] = useState<string | null>(null)
  const spec = draft.spec
  const models = useQuery({ queryKey: ['models'], queryFn: () => rpc.models.list() })
  const preview = useQuery({
    queryKey: [...draftKey(botId), 'preview', draft.updatedAt], queryFn: () => rpc.bots.versions.preview({ botId, target: 'draft' }),
    staleTime: 0, refetchOnWindowFocus: false,
  })
  const ch = changedSet(preview.data?.changes ?? [])

  // Mọi lần lưu đi qua một hàng đợi và dựng patch từ nháp mới nhất, nên hai sửa liên tiếp không đè nhau.
  const latest = useRef<Draft>(draft)
  useEffect(() => { latest.current = draft }, [draft])
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const [saving, setSaving] = useState(0)
  const [saveError, setSaveError] = useState<Error | null>(null)
  /** Các lần flush trước: lần sau chờ chúng khôi phục xong bản vá lỗi rồi mới kết luận. */
  const flushing = useRef<Promise<unknown>>(Promise.resolve())
  /** Số thứ tự lần flush gần nhất có chứa từng ô: lần lỗi chỉ khôi phục ô không bị lần mới hơn thay. */
  const seqOf = useRef<Record<string, number>>({}); const seq = useRef(0)
  const enqueue = (make: (cur: BotSpec) => Patch, skillOverrides?: Overrides): Promise<void> => {
    setSaving((n) => n + 1)
    const job = chain.current.then(async () => {
      const d = await rpc.bots.draft.update({ botId, patch: make(latest.current.spec), skillOverrides })
      latest.current = d; qc.setQueryData(draftKey(botId), d); setSaveError(null)
    })
    chain.current = job.catch(() => {})
    return job.catch((e: Error) => { setSaveError(e); throw e }).finally(() => setSaving((n) => n - 1))
  }
  const discard = useMutation({
    mutationFn: () => rpc.bots.draft.discard({ botId }),
    onSuccess: async () => { qc.setQueryData(draftKey(botId), null); await qc.invalidateQueries({ queryKey: draftKey(botId) }); await qc.invalidateQueries({ queryKey: versionsKey(botId) }) },
  })

  const [instructions, setInstructions] = useState(spec.instructions)
  const [description, setDescription] = useState(spec.description)
  const insBox = useRef<HTMLTextAreaElement>(null); const descBox = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<Patch>({})
  // Đang gõ (còn giá trị chờ lưu) thì không ghi đè bằng giá trị từ máy chủ.
  useEffect(() => { if (document.activeElement !== insBox.current && pending.current.instructions === undefined) setInstructions(spec.instructions) }, [spec.instructions])
  useEffect(() => { if (document.activeElement !== descBox.current && pending.current.description === undefined) setDescription(spec.description) }, [spec.description])
  /** Lưu ngay các ô chữ đang chờ; chờ cả hàng đợi xong. Lỗi thì gộp lại bản vá chưa lưu (lần sau gửi lại) và trả false. */
  const flush = (): Promise<boolean> => {
    const prev = flushing.current
    const run = flushOnce(prev)
    flushing.current = run.then(() => {}, () => {})
    return run
  }
  const flushOnce = async (prev: Promise<unknown>): Promise<boolean> => {
    clearTimeout(timer.current); timer.current = undefined
    const patch = pending.current; pending.current = {}
    let mine = false
    if (Object.keys(patch).length) {
      const n = ++seq.current
      for (const k of Object.keys(patch)) seqOf.current[k] = n
      try { await enqueue(() => patch); dropOrphanKeys(botId, Object.keys(patch)) } catch {
        mine = true
        // Chỉ giữ lại ô chưa có giá trị mới hơn (đã xếp hàng bởi lần flush sau hoặc đang chờ ở pending): giá trị mới luôn thắng.
        const keep = Object.fromEntries(Object.entries(patch).filter(([k]) => seqOf.current[k] === n && !(k in pending.current)))
        pending.current = { ...keep, ...pending.current }
      }
    }
    await chain.current; await prev
    return !mine && Object.keys(pending.current).length === 0
  }
  const flushRef = useRef(flush); flushRef.current = flush
  useEffect(() => {
    // Đăng ký của bản mới (cùng bot) không bị bản cũ xoá khi tháo.
    const mine = () => flushRef.current()
    const orphan = orphans.get(botId)
    if (orphan) {
      orphans.delete(botId)
      pending.current = { ...orphan, ...pending.current }
      if (typeof orphan.instructions === 'string') setInstructions(orphan.instructions)
      if (typeof orphan.description === 'string') setDescription(orphan.description)
      timer.current = setTimeout(() => { void flushRef.current() }, SAVE_DELAY_MS)
    }
    flushers.set(botId, mine)
    const adopt = (left: Record<string, unknown>) => {
      const keep = Object.fromEntries(Object.entries(left).filter(([k]) => !(k in seqOf.current) && !(k in pending.current)))
      if (!Object.keys(keep).length) return
      pending.current = { ...keep, ...pending.current }
      if (typeof keep.instructions === 'string') setInstructions(keep.instructions)
      if (typeof keep.description === 'string') setDescription(keep.description)
      clearTimeout(timer.current); timer.current = setTimeout(() => { void flushRef.current() }, SAVE_DELAY_MS)
    }
    adopters.set(botId, adopt)
    return () => {
      if (adopters.get(botId) === adopt) adopters.delete(botId)
      void flushRef.current().then((ok) => {
        // Lưu lúc tháo lỗi: giữ bản vá ở cấp module; flushDraft kế tiếp gửi lại và báo false nếu vẫn lỗi.
        if (ok || !Object.keys(pending.current).length) return
        const left = pending.current; pending.current = {}
        const next = adopters.get(botId)
        if (next) { next(left); return }
        orphans.set(botId, { ...orphans.get(botId), ...left })
        const retry = async (): Promise<boolean> => {
          const patch = orphans.get(botId)
          if (!patch) return true
          try {
            const d = await rpc.bots.draft.update({ botId, patch: patch as Patch })
            orphans.delete(botId); qc.setQueryData(draftKey(botId), d)
            if (flushers.get(botId) === retry) flushers.delete(botId)
            return true
          } catch { return false }
        }
        if (!flushers.has(botId)) flushers.set(botId, retry)
      })
      if (flushers.get(botId) === mine) flushers.delete(botId)
    }
  }, [botId])
  const later = (patch: Patch) => {
    pending.current = { ...pending.current, ...patch }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, SAVE_DELAY_MS)
  }
  const openDialog = async (d: 'apply' | 'compare') => { if (await flush()) setDialog(d) }
  const save = { isPending: saving > 0, mutate: (v: { patch: Patch }) => { void enqueue(() => v.patch).catch(() => {}) } }
  const saveWith = (make: (cur: BotSpec) => Patch) => { void enqueue(make).catch(() => {}) }

  const main = spec.models[0]
  const options = (models.data ?? []).flatMap((c) => c.models.map((m) => ({ value: `${c.id}/${m}`, label: (models.data?.length ?? 0) > 1 ? `${m} · ${c.label}` : m })))
  const mainValue = main ? `${main.credentialId}/${main.modelId}` : ''
  const unknownMain = main && !options.some((o) => o.value === mainValue)
  const pickModel = (v: string) => {
    const i = v.indexOf('/'); const next = { credentialId: v.slice(0, i), modelId: v.slice(i + 1) }
    saveWith((cur) => ({ models: [next, ...cur.models.slice(1).filter((m) => !(m.credentialId === next.credentialId && m.modelId === next.modelId))] }))
  }
  const labelOf = (credentialId: string, modelId: string) => options.find((o) => o.value === `${credentialId}/${modelId}`)?.label ?? modelId
  const err = saveError ?? discard.error
  const others = (skillId: string) => preview.data?.sharedSkills.find((s) => s.skillId === skillId)?.otherBots ?? []
  const idp = useId()

  return (
    <div className="dr">
      <section className="dr-strip" aria-label="Đang sửa nháp">
        <h3>Đang sửa nháp</h3>
        <p>{`Bot vẫn chạy bản ${draft.liveVersion} cho tới khi anh áp dụng. Dựng từ bản ${draft.baseVersion} · lưu tự động ${fmtHm(new Date(draft.updatedAt))}.`}</p>
        {draft.stale && <p className="dr-stale" role="status">Bản đang dùng đã đổi từ khi tạo nháp</p>}
        {err && <p className="form-error small" role="alert">{(err as Error).message}</p>}
        <div className="dr-acts">
          <button type="button" className="btn-primary" onClick={() => { void openDialog('apply') }}>Áp dụng…</button>
          <button type="button" className="ghost" onClick={() => { void openDialog('compare') }}>{`So với bản ${draft.liveVersion}`}</button>
          {confirm ? (
            <span className="dr-confirm" role="group" aria-label="Xác nhận bỏ nháp">
              <span>Bỏ hết sửa trong nháp?</span>
              <button type="button" className="ghost danger" disabled={discard.isPending} onClick={() => discard.mutate()}>Bỏ nháp</button>
              <button type="button" className="ghost plain" onClick={() => setConfirm(false)}>Giữ lại</button>
            </span>
          ) : <button type="button" className="ghost plain" onClick={() => setConfirm(true)}>Bỏ nháp</button>}
        </div>
      </section>

      <section className="dr-sec">
        <header><label htmlFor={`${idp}-i`}>Chỉ dẫn cho Agent</label><Edited on={ch.instructions} /></header>
        <textarea id={`${idp}-i`} ref={insBox} value={instructions} maxLength={20000} onBlur={() => { void flush() }}
          onChange={(e) => { setInstructions(e.target.value); later({ instructions: e.target.value }) }} />
      </section>
      <section className="dr-sec">
        <header><label htmlFor={`${idp}-d`}>Mô tả</label><Edited on={ch.description} /></header>
        <textarea id={`${idp}-d`} ref={descBox} value={description} maxLength={200} rows={2} onBlur={() => { void flush() }}
          onChange={(e) => { setDescription(e.target.value); later({ description: e.target.value }) }} />
      </section>
      <section className="dr-sec">
        <header><label htmlFor={`${idp}-m`}>Model</label><Edited on={ch.model} /></header>
        <select id={`${idp}-m`} value={mainValue} onChange={(e) => pickModel(e.target.value)}>
          {unknownMain && <option value={mainValue}>{`${main.modelId} (không còn dùng được)`}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {spec.models.length > 1 && <p className="faint small">{`Dự phòng: ${spec.models.slice(1).map((m) => labelOf(m.credentialId, m.modelId)).join(', ')}`}</p>}
      </section>
      <section className="dr-sec">
        <header><h4>Skill</h4><Edited on={ch.skills} /></header>
        {spec.skills.length === 0 && <p className="faint small">Chưa gắn skill nào.</p>}
        <ul className="dr-list">
          {spec.skills.map((s) => {
            const over = !!draft.skillOverrides[s.skillId]
            return (
              <li key={s.skillId}>
                <span className="dr-item"><b>{s.name}</b>
                  {over && <small>{`Nội dung sửa trong nháp${others(s.skillId).length ? ` · ${others(s.skillId).join(', ')} cũng dùng skill này` : ''}`}</small>}
                </span>
                <button type="button" className="ghost sm" onClick={() => setEditSkill(s.skillId)}>Sửa</button>
                <button type="button" className="icon-btn sm" aria-label={`Gỡ skill ${s.name} khỏi nháp`} disabled={save.isPending}
                  onClick={() => saveWith((cur) => ({ skills: cur.skills.filter((x) => x.skillId !== s.skillId) }))}>✕</button>
              </li>
            )
          })}
        </ul>
      </section>
      <section className="dr-sec">
        <header><label htmlFor={`${idp}-a`}>Chế độ duyệt</label><Edited on={ch.mode} /></header>
        <select id={`${idp}-a`} value={spec.approvalMode} onChange={(e) => save.mutate({ patch: { approvalMode: e.target.value as (typeof MODES)[number][0] } })}>
          {MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </section>
      <section className="dr-sec">
        <header><h4>Kết nối</h4><Edited on={ch.connections} /></header>
        {spec.connections.length === 0 && <p className="faint small">Chưa gắn kết nối nào.</p>}
        <ul className="dr-list">
          {spec.connections.map((c) => (
            <li key={c.connectionId}>
              <span className="dr-item"><b>{c.label}</b></span>
              <button type="button" className="icon-btn sm" aria-label={`Gỡ kết nối ${c.label} khỏi nháp`} disabled={save.isPending}
                onClick={() => saveWith((cur) => ({ connections: cur.connections.filter((x) => x.connectionId !== c.connectionId) }))}>✕</button>
            </li>
          ))}
        </ul>
      </section>

      {dialog === 'apply' && <ApplyDialog botId={botId} botName={botName} mode={{ kind: 'draft' }} onClose={() => setDialog(null)} />}
      {dialog === 'compare' && <BotCompare botId={botId} botName={botName} initial={{ a: 'live', b: 'draft' }} onClose={() => setDialog(null)} />}
      {editSkill && (
        <SkillOverrideDialog skill={spec.skills.find((s) => s.skillId === editSkill)!} override={draft.skillOverrides[editSkill]}
          onSave={(o) => enqueue(() => ({}), { [editSkill]: o })} onClose={() => setEditSkill(null)} />
      )}
    </div>
  )
}
