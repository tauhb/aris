import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { reloadVoiceList } from '../lib/speech/useVoice.ts'

const KEY = ['admin', 'voice']
const sep = '\u0001'

/** Thẻ "Giọng" ở Tổng quan (admin-giong-*): giọng mặc định của bot, khoá nhận giọng mặc định, công tắc khoá riêng. Đổi là lưu ngay. */
export function VoiceCard() {
  const rpc = useRpc(); const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.voice.get({}) })
  const set = useMutation({
    mutationFn: (v: Parameters<typeof rpc.admin.voice.set>[0]) => rpc.admin.voice.set(v),
    onSuccess: (r) => { qc.setQueryData(KEY, r); void reloadVoiceList(rpc); void qc.invalidateQueries({ queryKey: ['voice'] }); void qc.invalidateQueries({ queryKey: ['admin', 'overview'] }) },
  })
  const d = q.data
  const voiceValue = d?.voiceCredentialId && d.voiceId ? `${d.voiceCredentialId}${sep}${d.voiceId}` : ''
  return (
    <section className="adm-card mrv-card" aria-label="Giọng">
      <header><h2>Giọng</h2></header>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><label htmlFor={`${id}-v`}><b>Giọng mặc định</b></label><span className="adm-faint">Bot chưa chọn giọng thì đọc bằng giọng này</span></span>
        <select id={`${id}-v`} value={voiceValue} disabled={!d || set.isPending}
          onChange={(e) => { const [credentialId, voiceId] = e.target.value.split(sep); set.mutate({ voice: credentialId && voiceId ? { credentialId, voiceId } : null }) }}>
          <option value="">Giọng trình duyệt</option>
          {d?.speakKeys.flatMap((k) => k.voices.map((v) => <option key={`${k.credentialId}/${v.id}`} value={`${k.credentialId}${sep}${v.id}`}>{`${v.name} · ${k.label}`}</option>))}
        </select>
      </div>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><label htmlFor={`${id}-s`}><b>Nhận giọng</b></label><span className="adm-faint">Khoá chuyển giọng nói thành chữ cho cả công ty</span></span>
        <select id={`${id}-s`} value={d?.sttCredentialId ?? ''} disabled={!d || set.isPending} onChange={(e) => set.mutate({ sttCredentialId: e.target.value || null })}>
          <option value="">Trình duyệt</option>
          {d?.listenKeys.map((k) => <option key={k.credentialId} value={k.credentialId}>{k.label}</option>)}
        </select>
      </div>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><b id={`${id}-m`}>Cho thành viên thêm khoá riêng</b><span className="adm-faint">Khoá giọng riêng chỉ dùng cho bot trong space Cá nhân</span></span>
        <input type="checkbox" className="switch" role="switch" aria-checked={d?.memberVoiceKeys ?? false} aria-labelledby={`${id}-m`} checked={d?.memberVoiceKeys ?? false} disabled={!d || set.isPending} onChange={(e) => set.mutate({ memberVoiceKeys: e.target.checked })} />
      </div>
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </section>
  )
}
