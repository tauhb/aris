import { CHANNEL_TEXT_MAX } from '@aris/contracts/channels'
import type { CardOut } from '../adapters/types.ts'

/** Giá trị nút hợp lệ (như Slack): `<id tin>|<lựa chọn>`. Nút bấm có value khác thì bỏ. */
export const LARK_BUTTON_VALUE = /^[A-Za-z0-9_-]{1,64}\|[a-z0-9_-]{1,32}$/

/** Thẻ tương tác Lark (schema 1.0, `update_multi` để patch được). Nút: value `{ v: "<id>|<lựa chọn>" }`; nút link mở aris. Thẻ `done`: bỏ nút, ghi trạng thái. */
export function larkCard(c: CardOut): Record<string, unknown> {
  // Nội dung là chữ thường (plain_text), không markdown: chữ do người/bot viết không tự thành link, in đậm hay nhắc người (`<at>`).
  const elements: unknown[] = [{ tag: 'div', text: { tag: 'plain_text', content: c.body.slice(0, CHANNEL_TEXT_MAX.lark) || ' ' } }]
  if (c.done) elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: c.done.slice(0, 200) }] })
  const actions = [
    ...c.buttons.map((b) => ({ tag: 'button', text: { tag: 'plain_text', content: b.label.slice(0, 40) }, type: b.style === 'primary' ? 'primary' : b.style === 'danger' ? 'danger' : 'default', value: { v: b.value } })),
    ...(c.link && /^https?:\/\//.test(c.link.url) ? [{ tag: 'button', text: { tag: 'plain_text', content: c.link.label.slice(0, 40) }, type: 'default', url: c.link.url }] : []),
  ]
  if (actions.length && !c.done) elements.push({ tag: 'action', actions })
  return { config: { wide_screen_mode: true, update_multi: true }, header: { title: { tag: 'plain_text', content: c.title.slice(0, 100) } }, elements }
}
