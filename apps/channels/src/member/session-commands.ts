// NC17: lệnh phiên trong tin nhắn riêng với bot (Slack, Lark). Không tốn lượt model; trong nhóm đi như tin thường.
const NEW = new Set(['/moi', '/mới', '/new'])
const STATUS = new Set(['/phien', '/phiên', '/context'])
export function sessionCommand(text: string): 'new' | 'status' | null {
  const t = text.trim().toLowerCase()
  return NEW.has(t) ? 'new' : STATUS.has(t) ? 'status' : null
}
