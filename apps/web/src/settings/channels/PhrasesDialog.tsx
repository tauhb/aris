import { type FormEvent, useRef, useState } from 'react'
import { CHANNEL_LIMITS } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'

/** Textarea, mỗi dòng một cụm từ, tối đa CHANNEL_LIMITS.phrases dòng. */
export function PhrasesDialog({ phrases, onClose, onSave }: { phrases: string[]; onClose(): void; onSave(p: string[]): Promise<unknown> }) {
  const [text, setText] = useState(phrases.join('\n'))
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  const list = text.split('\n').map((s) => s.trim()).filter(Boolean)
  const bad = list.length > CHANNEL_LIMITS.phrases || list.some((p) => p.length > CHANNEL_LIMITS.phraseLen)
  const submit = (e: FormEvent) => { e.preventDefault(); if (!bad) void onSave(list).catch(() => {}) }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chp-h">
      <div className="ng-head"><h2 id="chp-h">Cụm từ chuyển người thật</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        <div className="field"><label htmlFor="chp-t">Mỗi dòng một cụm từ</label><textarea id="chp-t" rows={6} value={text} onChange={(e) => setText(e.target.value)} /></div>
        <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={bad}>Lưu</button></div>
      </form>
    </div></div>
  )
}
