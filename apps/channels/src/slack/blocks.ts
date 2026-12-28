import type { CardOut } from '../adapters/types.ts'

/** mrkdwn/chữ của Slack: chỉ cần thoát &, <, > (không để chữ của bot/người tạo thành link giả, `<!channel>` hay nhắc tên). */
export const md = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Thoát rồi cắt ≤ max ký tự: cắt theo code point (không tách emoji) và không cắt giữa thực thể `&amp;`. */
export const mdFit = (t: string, max: number) => {
  let out = ''
  for (const ch of t) { const e = md(ch); if (out.length + e.length > max) break; out += e }
  return out
}
const cut = (t: string, max: number) => Array.from(t).slice(0, max).join('')

/** Thẻ → Block Kit: tiêu đề + nội dung; thẻ đã xử lý thì thêm dòng trạng thái và bỏ nút. Nút aris mang `action_id: 'aris_btn'`; nút link chỉ nhận http(s). */
export function cardBlocks(c: CardOut): unknown[] {
  const title = mdFit(c.title, 200)
  const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text: `*${title}*\n${mdFit(c.body, 2900 - title.length - 3)}` } }]
  if (c.done) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: mdFit(c.done, 2900) }] })
  const els = [
    ...c.buttons.map((b) => ({ type: 'button', action_id: 'aris_btn', text: { type: 'plain_text', text: cut(b.label, 75) }, value: b.value, ...(b.style ? { style: b.style } : {}) })),
    ...(c.link && /^https?:\/\//i.test(c.link.url) ? [{ type: 'button', action_id: 'aris_link', text: { type: 'plain_text', text: cut(c.link.label, 75) }, url: c.link.url }] : []),
  ]
  if (els.length && !c.done) blocks.push({ type: 'actions', elements: els })
  return blocks
}
