import { useRef } from 'react'
import { type IconName, Icon } from '../components/Icon.tsx'
import { useThreadAccess } from './ThreadAccess.tsx'

export type GoalState = 'running' | 'done' | 'blocked' | 'stopped' | 'exhausted' | 'timeout'
export interface GoalCardData { kind: 'goal'; goalId: string; objective: string; round: number; maxRounds: number; state: GoalState; blockedReason?: string }

/**
 * Dòng trạng thái của thẻ. Goal xong hay bị chặn ngay trong lượt đầu (chưa có vòng tự động nào, round 0)
 * thì không có "vòng 0/10" để nói: chỉ ghi "Xong", "Bị chặn", "Đã dừng".
 */
export function goalLine(c: Pick<GoalCardData, 'state' | 'round' | 'maxRounds'>): string {
  const at = c.round > 0 ? ` ở vòng ${c.round}/${c.maxRounds}` : ''
  switch (c.state) {
    case 'running': return c.round > 0 ? `Mục tiêu · Vòng ${c.round}/${c.maxRounds}` : 'Mục tiêu · Đang làm'
    case 'done': return `Mục tiêu · Xong${at}`
    case 'blocked': return `Mục tiêu · Bị chặn${at}`
    case 'stopped': return `Mục tiêu · Đã dừng${at}`
    // Hạn tổng 60 phút của goal (tính từ lúc tạo): nói rõ vì sao dừng, khác "Đã dừng" do người bấm.
    case 'timeout': return `Mục tiêu · Hết giờ${at}, quá 60 phút`
    case 'exhausted': return `Mục tiêu · Hết số vòng, ${c.maxRounds}/${c.maxRounds}`
  }
}

const MARK: Record<Exclude<GoalState, 'running'>, { name: IconName; tone: string }> = {
  done: { name: 'check', tone: 'ok' }, blocked: { name: 'warn', tone: 'warn' }, exhausted: { name: 'warn', tone: 'warn' }, timeout: { name: 'warn', tone: 'warn' }, stopped: { name: 'stop', tone: 'off' },
}

/** Mục tiêu bot đang theo đuổi: một thẻ cho cả goal, đổi tại chỗ qua các vòng. Nút Dừng chỉ có khi đang chạy và đi đúng đường Dừng của khung nhắn. */
export function GoalCard({ card, onStop }: { card: GoalCardData; onStop?: () => void }) {
  const box = useRef<HTMLElement>(null)
  const { readOnly } = useThreadAccess()
  const running = card.state === 'running'
  const mark = card.state === 'running' ? null : MARK[card.state]
  return (
    <div className="goal-w">
      <section ref={box} className="goal" data-goal={card.state} aria-label="Mục tiêu" tabIndex={running ? -1 : undefined}>
        <span className={`goal-i${mark ? ` ${mark.tone}` : ''}`}>{mark ? <Icon name={mark.name} /> : <span className="spin" aria-hidden="true" />}</span>
        <div className="goal-b">
          <p className="goal-o">{card.objective}</p>
          <p className="goal-m" role={running ? 'status' : undefined}>{goalLine(card)}</p>
          {card.state === 'blocked' && card.blockedReason && <p className="goal-why">{card.blockedReason}</p>}
        </div>
        {running && onStop && !readOnly && <button type="button" className="goal-stop" aria-label="Dừng mục tiêu" onClick={() => { onStop(); box.current?.focus() }}>Dừng</button>}
      </section>
    </div>
  )
}
