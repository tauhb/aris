import type { CSSProperties } from 'react'
import { MASCOTS } from '../lib/mascots.ts'

const BY_ID = new Map(MASCOTS.map((m) => [m.id, m]))
const pick = (id: string) => BY_ID.get(id) ?? BY_ID.get('aris')!

export const mascotColor = (id: string) => pick(id).color

/** Gắn class "eye" cho phần tô trắng để mắt chớp được (giống aris-ui-kit của aris-agent). */
const markEyes = (body: string) =>
  body.replace(/<(g|circle|ellipse|rect|path)\b([^>]*?)(\/?)>/g, (all, tag, attrs, end) =>
    /(fill|stroke)="#(?:fff|ffffff)"/i.test(attrs) ? `<${tag} class="eye"${attrs}${end}>` : all)

export function Mascot({ id, size = 28, working = false, label }: { id: string; size?: number; working?: boolean; label?: string }) {
  const m = pick(id)
  const style = { width: size, height: size, '--bot': m.color } as CSSProperties
  return (
    <span className={`mascot${working ? ' is-working' : ''}`} style={style}>
      <svg viewBox="0 0 100 100" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: hình linh vật là hằng sinh từ bộ linh vật (mascots.ts)
        dangerouslySetInnerHTML={{ __html: markEyes(m.body) }} />
    </span>
  )
}

/** Chỗ của bot đã rời nhóm: tròn xám trung tính, không màu bot, để không đọc nhầm là linh vật Aris hay một bot còn trong nhóm. */
export function GoneMark({ size = 22 }: { size?: number }) {
  return <span className="gone-mark" style={{ width: size, height: size }} aria-hidden="true" />
}
