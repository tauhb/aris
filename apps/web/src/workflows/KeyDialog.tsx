import { useEffect, useRef, useState } from 'react'
import { copyText } from '../chat/text.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/**
 * Khoá webhook trả về một lần (khi bật hoặc xuất bản): phải cho người dùng chép, đóng rồi không xem lại được.
 * Bấm nền không đóng hộp (tránh mất khoá do lỡ tay); đóng bằng nút Đóng hoặc Esc. "Đã sao chép" chỉ hiện khi chép thật sự thành công.
 */
export function KeyDialog({ name, secret, onClose }: { name: string; secret: string; onClose(): void }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  useDialogTrap(boxRef, { onClose })
  useEffect(() => { btnRef.current?.focus() }, [])
  const copy = async () => {
    try { await copyText(secret); setCopied(true); setFailed(false) } catch { setCopied(false); setFailed(true) }
  }
  return (
    <div className="ng-overlay">
      <div ref={boxRef} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-key-title">
        <h2 id="wf-key-title">Khoá webhook</h2>
        <p className="sp-body">{`Khoá của workflow ${name} chỉ hiện một lần. Hãy sao chép và cất ở nơi an toàn; đóng hộp này là không xem lại được (có thể xoay khoá mới trong canvas).`}</p>
        <code className="wf-key">{secret}</code>
        {failed && <p className="form-error" role="alert">Không sao chép được. Hãy bôi đen khoá ở trên rồi chép tay.</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Đóng</button>
          <button ref={btnRef} type="button" className="btn-primary" onClick={() => void copy()}>{copied ? 'Đã sao chép' : 'Sao chép'}</button>
        </div>
      </div>
    </div>
  )
}
