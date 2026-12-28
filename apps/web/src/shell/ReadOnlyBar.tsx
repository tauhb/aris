import { Icon } from '../components/Icon.tsx'

/** Dải thay ô nhắn khi quản trị xem thread của người khác (bản vẽ thread riêng màn 8). */
export function ReadOnlyBar({ personName, botName, onBack }: { personName: string; botName: string; onBack: () => void }) {
  return (
    <div className="composer-wrap">
      <div className="readonly-bar" role="status">
        <Icon name="eye" />
        <span className="readonly-text">Bạn đang xem thread của {personName} với {botName}. Chỉ đọc<span className="readonly-long">, không nhắn được ở đây</span>.</span>
        <button type="button" className="readonly-back" onClick={onBack}>Về thread của tôi</button>
      </div>
    </div>
  )
}
