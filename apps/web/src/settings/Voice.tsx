import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { reloadVoiceList, useVoiceList, type VoiceList } from '../lib/speech/useVoice.ts'
import { usePopover } from '../lib/usePopover.ts'
import { apiErrText } from './ApiKeyDialog.tsx'
import { VoiceSettings } from './VoiceSettings.tsx'
import { VoicePickerDialog } from './voice/VoicePicker.tsx'
import { stopSpeaking } from '../lib/speech/speak.ts'
import { AddVoiceKey } from './voice/AddVoiceKey.tsx'
import { VOICE_KIND_LABEL, VoiceLogo } from './voice/VoiceLogo.tsx'

type Key = VoiceList['keys'][number]

function KeyMenu({ k, onCheck, onRemove }: { k: Key; onCheck(): void; onRemove(): void }) {
  const pop = usePopover()
  return (
    <div className="fallback-wrap" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Thao tác với ${k.label}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { onCheck(); pop.setOpen(false) }}><span>Kiểm lại</span></button>
          <button type="button" role="menuitem" className="menu-none" onClick={() => { onRemove(); pop.setOpen(false) }}><span>Xoá khoá</span></button>
        </div>
      )}
    </div>
  )
}

const STATUS: Record<Key['status'], string> = { ok: 'Hoạt động', down: 'Không phản hồi', unknown: 'Chưa kiểm' }

function KeyRow({ k, busy, onCheck, onRemove }: { k: Key; busy: boolean; onCheck(): void; onRemove(): void }) {
  const uses = [k.canSpeak && 'Đọc', k.canListen && 'Nhận giọng'].filter(Boolean).join(', ')
  const sub = [k.kind === 'openai_compat' ? k.baseUrl ?? VOICE_KIND_LABEL[k.kind] : VOICE_KIND_LABEL[k.kind], k.keyHint && `khoá …${k.keyHint}`, k.scope === 'org' ? 'Công ty' : 'Cá nhân', uses].filter(Boolean).join(' · ')
  return (
    <div className="voice-key">
      <VoiceLogo kind={k.kind} />
      <div className="who"><b>{k.label}</b><small>{sub}</small></div>
      <span className={`voice-status ${k.status}`}>{busy ? 'Đang kiểm…' : STATUS[k.status]}</span>
      {k.canManage ? <KeyMenu k={k} onCheck={onCheck} onRemove={onRemove} /> : <span className="voice-menu-gap" />}
    </div>
  )
}

/** Dòng "Giọng mặc định" dưới khoá đọc được (bản vẽ giong-mac-dinh-*). */
function DefaultRow({ k, onPick, onTry, trying }: { k: Key; onPick(): void; onTry(voiceId: string): void; trying: string | null }) {
  if (!k.canSpeak) return null
  const d = k.defaultVoice
  return (
    <div className="voice-default">
      <span className="l">Giọng mặc định</span>
      {d ? <b>{d.name}</b> : <span className="none">Chưa chọn</span>}
      <span className="acts">
        {d && <button type="button" className="icon-btn voice-try" aria-label={`Nghe thử ${d.name}`} aria-pressed={trying === `${k.id}/${d.id}`} onClick={() => onTry(d.id)}><Icon name="speaker" /></button>}
        {k.canSetDefault && <button type="button" className="kn-btn" aria-label={`${d ? 'Đổi' : 'Chọn'} giọng mặc định của ${k.label}`} onClick={onPick}>{d ? 'Đổi' : 'Chọn'}</button>}
      </span>
    </div>
  )
}

/** Cài đặt → Voice (GĐ 6B): khoá giọng, đọc to bằng gì, nhận giọng bằng gì, và khối Giọng trình duyệt của 6A. */
export function Voice() {
  const id = useId()
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useVoiceList()
  const [loaded, setLoaded] = useState(false)
  // Mở trang thì tải lại: khoá hay lựa chọn có thể vừa đổi ở chỗ khác.
  useEffect(() => { void reloadVoiceList(rpc).then(() => setLoaded(true)) }, [rpc])
  const [adding, setAdding] = useState(false)
  const [picking, setPicking] = useState<string | null>(null)
  // Nghe thử giọng mặc định ngay ở dòng của khoá; một giọng một lúc.
  const [trying, setTrying] = useState<string | null>(null)
  const player = useRef<HTMLAudioElement | null>(null)
  const stopTry = () => { player.current?.pause(); player.current = null; setTrying(null) }
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ dừng khi rời trang
  useEffect(() => stopTry, [])
  const tryVoice = (credentialId: string, voiceId: string) => {
    const key = `${credentialId}/${voiceId}`
    if (trying === key) { stopTry(); return }
    stopTry(); stopSpeaking()
    const a = new Audio(`/api/voice/preview?credentialId=${encodeURIComponent(credentialId)}&voiceId=${encodeURIComponent(voiceId)}`)
    a.onended = () => { if (player.current === a) stopTry() }
    a.onerror = () => { if (player.current === a) stopTry() }
    player.current = a; setTrying(key)
    void a.play().catch(() => { if (player.current === a) stopTry() })
  }
  const [note, setNote] = useState<string | null>(null)
  // Đổi khoá thì danh sách giọng ở ngăn bot (luôn gắn sẵn) cũng phải tải lại.
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['voice'] }); return reloadVoiceList(rpc) }
  const check = useMutation({ mutationFn: (credentialId: string) => rpc.voice.check({ credentialId }), onSuccess: (r) => { setNote(r.ok ? null : r.message); void refresh() } })
  const remove = useMutation({ mutationFn: (credentialId: string) => rpc.voice.remove({ credentialId }), onSuccess: () => { setNote(null); void refresh() }, onError: (e) => setNote(apiErrText(e)) })
  const pref = useMutation({ mutationFn: (p: { readWith?: 'bot' | 'browser'; sttWith?: string }) => rpc.voice.setPref(p), onSuccess: () => void refresh(), onError: (e) => setNote(apiErrText(e)) })
  const v = q.data
  const listen = v ? v.keys.filter((k) => k.canListen) : []
  const sttOptions: Array<[string, string]> = [
    ...(v?.orgStt ? [['org', `Theo công ty · ${v.orgStt.label}`] as [string, string]] : []),
    ['browser', 'Trình duyệt'],
    ...listen.filter((k) => k.id !== v?.orgStt?.credentialId || k.scope === 'personal').map((k) => [k.id, k.label] as [string, string]),
  ]
  const sttValue = v && sttOptions.some(([x]) => x === v.pref.sttWith) ? v.pref.sttWith : 'browser'
  const canAdd = !!v && (v.canAddOrg || v.canAddPersonal)
  return (
    <section className="voice-page">
      <h2>Voice</h2>
      <div className="block voice-keys">
        {!v && !loaded && <p className="group-empty">Đang tải…</p>}
        {v?.keys.length ? v.keys.map((k) => (
          <div key={k.id} className="voice-key-wrap">
            <KeyRow k={k} busy={check.isPending && check.variables === k.id} onCheck={() => check.mutate(k.id)} onRemove={() => remove.mutate(k.id)} />
            <DefaultRow k={k} onPick={() => setPicking(k.id)} onTry={(v) => tryVoice(k.id, v)} trying={trying} />
          </div>
        )) : loaded && <p className="group-empty">{canAdd ? 'Chưa có khoá giọng nào. Bot đọc bằng giọng trình duyệt.' : 'Công ty chưa có khoá giọng. Quản trị sẽ thêm cho cả công ty.'}</p>}
        {note && <p className="form-error" role="alert">{note}</p>}
        {canAdd && <div className="voice-add-row"><button type="button" className="ghost" onClick={() => setAdding(true)}><Icon name="plus" />Thêm provider</button></div>}
      </div>
      {v && (
        <div className="block voice-set">
          <div className="voice-row first"><label htmlFor={`${id}-r`}>Đọc to bằng</label>
            <select id={`${id}-r`} value={v.pref.readWith} disabled={pref.isPending} onChange={(e) => pref.mutate({ readWith: e.target.value as 'bot' | 'browser' })}>
              <option value="bot">Giọng của bot</option>
              <option value="browser">Giọng trình duyệt (miễn phí)</option>
            </select>
          </div>
          <div className="voice-row"><label htmlFor={`${id}-s`}>Nhận giọng bằng</label>
            <select id={`${id}-s`} value={sttValue} disabled={pref.isPending} onChange={(e) => pref.mutate({ sttWith: e.target.value })}>
              {sttOptions.map(([x, l]) => <option key={x} value={x}>{l}</option>)}
            </select>
          </div>
        </div>
      )}
      <VoiceSettings />
      {picking && <VoicePickerDialog credentialId={picking} onClose={() => setPicking(null)} onDone={() => void refresh()} />}
      {adding && <AddVoiceKey onClose={() => setAdding(false)} onSaved={() => void refresh()} />}
    </section>
  )
}
