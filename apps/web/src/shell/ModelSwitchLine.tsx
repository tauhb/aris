import type { ChainCause } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { providerOfCred, shortModelName } from '../lib/providers.ts'
import { fmtListTime, fmtUntil } from '../lib/time.ts'

export interface ModelSwitchCard { kind: 'model_switch'; to: string; causes: ChainCause[]; noImage: boolean }
export interface ModelFailedData {
  kind: 'model_failed'
  failures: Array<{ model: string; kind: string; until?: number | string }>
}
/** Nhà cung cấp, đủ để chọn logo. */
export interface SwitchCred { id: string; label: string; baseUrl: string | null }

const CAUSE: Record<ChainCause['kind'], (name: string, until?: number) => string> = {
  limit: (n, until) => (until ? `${n} hết lượt tới ${fmtUntil(until)}` : `${n} hết lượt`),
  timeout: (n) => `${n} không phản hồi`,
  error: (n) => `${n} không phản hồi`,
  auth: (n) => `khoá của ${n} không còn hiệu lực`,
  off: (n) => `công ty đã tắt ${n}`,
  // Sự kiện cũ (trước 25/11/2026, khi model chưa có giá còn bị chặn lúc có trần): nay không còn tạo ra.
  unpriced: (n) => `${n} chưa có giá`,
}

/** Câu sau "Đang dùng <model>": vì sao không dùng model đầu, kèm lưu ý khi lượt có ảnh mà model này không xem được. */
export function switchSentence(c: { causes: ChainCause[]; noImage: boolean }): string {
  const why = `vì ${c.causes.map((x) => CAUSE[x.kind](x.name, x.until)).join(' và ')}.`
  return c.noImage ? `${why} Model này không xem được ảnh bạn gửi.` : why
}

/** Dòng sự kiện trong chat: bot đang chạy bằng model dự phòng. Không phải tin nhắn nên không có trả lời, cảm xúc. */
export function ModelSwitchLine({ card, at, creds = [] }: { card: ModelSwitchCard; at: Date; creds?: SwitchCred[] }) {
  const cred = creds.find((c) => c.id === card.to.slice(0, card.to.indexOf('/')))
  return (
    <p className="ms-line">
      {cred ? <ProviderLogo provider={providerOfCred(cred)} /> : <span className="prov-logo custom"><Icon name="server" /></span>}
      <span>Đang dùng <b>{shortModelName(card.to)}</b> {switchSentence(card)}</span>
      <time>{fmtListTime(new Date(at))}</time>
    </p>
  )
}

export interface ModelReturnCard { kind: 'model_return'; to: string }
/** Dòng sự kiện: lượt này chạy lại bằng model đầu sau khi đã dùng dự phòng. */
export function ModelReturnLine({ card, at, creds = [] }: { card: ModelReturnCard; at: Date; creds?: SwitchCred[] }) {
  const cred = creds.find((c) => c.id === card.to.slice(0, card.to.indexOf('/')))
  return (
    <p className="ms-line">
      {cred ? <ProviderLogo provider={providerOfCred(cred)} /> : <span className="prov-logo custom"><Icon name="server" /></span>}
      <span>Đã quay lại <b>{shortModelName(card.to)}</b></span>
      <time>{fmtListTime(new Date(at))}</time>
    </p>
  )
}

/** Lý do một model trong chuỗi không trả lời được. */
function reasonOf(f: ModelFailedData['failures'][number]): string {
  if (f.kind === 'limit') return f.until ? `Hết lượt tới ${fmtUntil(f.until)}` : 'Hết lượt'
  if (f.kind === 'auth') return 'Khoá không còn hiệu lực'
  // Thẻ cũ (trước 25/11/2026): nay model chưa có giá không còn bị chặn.
  if (f.kind === 'unpriced') return 'Chưa có giá'
  return 'Máy chủ không phản hồi'
}

/** Thẻ khi cả chuỗi đều lỗi. Model bị công ty tắt không nằm trong danh sách: người dùng không làm gì được ở đây. */
export function ModelFailedCard({ card, botName, onEdit }: { card: ModelFailedData; botName: string; onEdit?: () => void }) {
  const list = card.failures.filter((f) => f.kind !== 'off')
  return (
    <div role="alert" className="finding fail">
      <span className="dot" />
      <div className="fail-body">
        <p className="fail-head"><b>{botName} chưa trả lời được.</b> {card.failures.length > 0 && list.length === 0 ? 'Công ty đã tắt các model trong chuỗi.' : list.length > 1 ? `Cả ${list.length} model trong chuỗi đều lỗi.` : 'Model trong chuỗi bị lỗi.'}</p>
        {list.length > 0 && (
          <div className="fail-grid">
            {list.flatMap((f) => [<b key={`${f.model}-n`}>{shortModelName(f.model)}</b>, <span key={`${f.model}-r`}>{reasonOf(f)}</span>])}
          </div>
        )}
        {onEdit && <button type="button" className="fail-edit" onClick={onEdit}>Sửa danh sách model</button>}
      </div>
    </div>
  )
}
