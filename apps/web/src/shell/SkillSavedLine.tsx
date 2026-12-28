import { useContext, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { RpcContext } from '../lib/rpc.ts'
import { openSkill } from '../lib/settings-param.ts'
import { fmtHm } from '../lib/time.ts'

/** Thẻ runtime đăng khi bot gọi save_skill (Task 2): revision là bản cũ để hoàn tác, 0 là skill mới tạo; ownerUserId là chủ skill (thẻ cũ không có). */
export interface SkillSavedCard { kind: 'skill_saved'; skillId: string; name: string; created: boolean; revision: number; ownerUserId?: string }

const CONFLICT_TEXT = 'Skill đã đổi sau lần lưu này, không hoàn tác được.'

/**
 * Dòng "✓ Đã lưu skill tên · 14:20 · Xem · Hoàn tác" (bản vẽ skills-office S3). Xem và Hoàn tác chỉ cho chủ skill (`owner`):
 * người khác mở trang Skills và Kết nối cũng không thấy skill này. Skill mới tạo thì hoàn tác là lưu trữ, hỏi lại trước;
 * skill cập nhật thì về bản trước. Skill đã đổi sau đó: câu báo ngắn thay cho lỗi máy.
 */
export function SkillSavedLine({ card, at, owner }: { card: SkillSavedCard; at: Date; owner: boolean }) {
  const rpc = useContext(RpcContext)
  const [state, setState] = useState<'idle' | 'confirm' | 'busy' | 'done' | string>('idle')
  async function undo() {
    if (!rpc) return
    setState('busy')
    try { await rpc.skills.undoSave({ skillId: card.skillId, revision: card.revision }); setState('done') } catch (e) {
      const code = (e as { code?: string }).code
      setState(code === 'CONFLICT' ? CONFLICT_TEXT : code === 'NOT_FOUND' ? 'Không còn skill này để hoàn tác.' : (e as Error).message || 'Không hoàn tác được, thử lại sau.')
    }
  }
  const done = state === 'done'
  const confirm = state === 'confirm'
  const err = state !== 'idle' && state !== 'busy' && state !== 'confirm' && !done ? state : null
  return (
    <p className="skill-saved">
      <Icon name="check" />
      <span>{card.created ? 'Đã lưu skill' : 'Đã cập nhật skill'}</span>
      <code>{card.name}</code>
      <span className="faint">· {fmtHm(at)}</span>
      {done && <span className="faint">· {card.created ? 'Đã hoàn tác, bỏ skill này' : 'Đã hoàn tác về bản trước'}</span>}
      {!done && owner && !confirm && <>
        <button type="button" className="ss-act" onClick={() => openSkill(card.name)}>Xem</button>
        <button type="button" className="ss-act" disabled={state === 'busy'} onClick={() => card.created ? setState('confirm') : void undo()}><Icon name="undo" />Hoàn tác</button>
      </>}
      {confirm && <>
        <span className="faint">·</span><span>Hoàn tác sẽ lưu trữ skill này.</span>
        <button type="button" className="ss-act" onClick={() => void undo()}>Lưu trữ</button>
        <button type="button" className="ss-act" onClick={() => setState('idle')}>Huỷ</button>
      </>}
      {err && <span className="form-error ss-err" role="alert">{err}</span>}
    </p>
  )
}
