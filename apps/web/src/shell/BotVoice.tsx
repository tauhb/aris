import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { stopSpeaking } from '../lib/speech/speak.ts'
import { usePopover } from '../lib/usePopover.ts'
import { voiceSub } from '../lib/speech/voiceLabel.ts'

type Pick = { credentialId: string; voiceId: string } | null

/** Ngăn bot → Cài đặt → dòng "Giọng" (GĐ 6B): "Theo công ty" hoặc một giọng của khoá bot dùng được; mỗi giọng nghe thử được. */
export function BotVoice({ botId }: { botId: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const pop = usePopover()
  const key = ['voice', 'bot', botId]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.voice.voices({ botId }) })
  const save = useMutation({
    mutationFn: (p: Pick) => rpc.voice.setBotVoice({ botId, credentialId: p?.credentialId ?? null, voiceId: p?.voiceId ?? null }),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  })
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const stop = () => { audio.current?.pause(); audio.current = null; setPlaying(null) }
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ dừng khi gỡ thẻ; stop chỉ đụng ref và setState
  useEffect(() => stop, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: đóng danh sách thì dừng nghe thử
  useEffect(() => { if (!pop.open) stop() }, [pop.open])
  const v = q.data
  if (!v || (!v.options.length && !v.current)) return null
  const all = v.options.flatMap((o) => o.voices.map((x) => ({ ...x, credentialId: o.credentialId, label: o.label })))
  const many = v.options.length > 1
  const cur = v.current ? all.find((x) => x.credentialId === v.current!.credentialId && x.id === v.current!.voiceId) : undefined
  const shown = cur ? cur.name : v.orgDefault ? `Theo công ty · ${v.orgDefault.name}` : 'Theo công ty'
  const play = (credentialId: string, voiceId: string) => {
    const id = `${credentialId}/${voiceId}`
    if (playing === id) { stop(); return }
    stop(); stopSpeaking()
    const a = new Audio(`/api/voice/preview?botId=${encodeURIComponent(botId)}&credentialId=${encodeURIComponent(credentialId)}&voiceId=${encodeURIComponent(voiceId)}`)
    a.onended = () => { if (audio.current === a) stop() }
    a.onerror = () => { if (audio.current === a) stop() }
    audio.current = a; setPlaying(id)
    void a.play().catch(() => { if (audio.current === a) stop() })
  }
  const choose = (p: Pick) => { pop.setOpen(false); save.mutate(p) }
  const listen = (credentialId: string, voiceId: string, name: string) => (
    <button type="button" className="icon-btn voice-try" aria-label={`Nghe thử ${name}`} aria-pressed={playing === `${credentialId}/${voiceId}`}
      onClick={(e) => { e.stopPropagation(); play(credentialId, voiceId) }}><Icon name="speaker" /></button>
  )
  return (
    <section className="psec bot-voice">
      <div className="bot-voice-row" ref={pop.ref}>
        <span className="t" id={`bv-${botId}`}>Giọng</span>
        <button type="button" className="ghost bot-voice-btn" aria-labelledby={`bv-${botId}`} aria-haspopup="listbox" aria-expanded={pop.open} disabled={!v.canEdit || save.isPending}
          onClick={() => pop.setOpen(!pop.open)}>{shown}{v.canEdit && <Icon name="chevron" />}</button>
        {pop.open && (
          <div className="menu bot-voice-menu" role="listbox" aria-label="Giọng">
            <div className={`bot-voice-opt${v.current ? '' : ' on'}`}>
              <button type="button" role="option" aria-selected={!v.current} onClick={() => choose(null)}>
                {!v.current && <Icon name="check" />}<span className="t"><b>Theo công ty</b><small>{v.orgDefault ? v.orgDefault.name : 'Giọng trình duyệt'}</small></span>
              </button>
              {v.orgDefault && listen(v.orgDefault.credentialId, v.orgDefault.voiceId, 'Theo công ty')}
            </div>
            {all.map((x) => {
              const on = v.current?.credentialId === x.credentialId && v.current.voiceId === x.id
              const sub = voiceSub(x, [many && x.label])
              return (
                <div key={`${x.credentialId}/${x.id}`} className={`bot-voice-opt${on ? ' on' : ''}`}>
                  <button type="button" role="option" aria-selected={on} onClick={() => choose({ credentialId: x.credentialId, voiceId: x.id })}>
                    {on && <Icon name="check" />}<span className="t"><b>{x.name}</b>{sub && <small>{sub}</small>}</span>
                  </button>
                  {listen(x.credentialId, x.id, x.name)}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
