// NC11: MCP server stdio. Mỗi tool gọi đúng một endpoint /v1 bằng khoá; chỉ đăng ký tool hợp mức khoá. Không có quyền nào ngoài khoá.
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { levelAllows, type ApiKeyLevel } from '@aris/contracts/public-api'
import type { ApiClient } from './http.ts'

const q = (o: Record<string, string | number | undefined>) => { const s = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') s.set(k, String(v)); const t = s.toString(); return t ? `?${t}` : '' }
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/)
const enc = encodeURIComponent

export const MCP_TOOLS = [
  { name: 'whoami', level: 'read', readOnly: true, description: 'Khoá, space và người đang dùng.', input: z.object({}), call: (api: ApiClient) => api.get('/v1/me') },
  { name: 'list_bots', level: 'read', readOnly: true, description: 'Liệt kê bot trong space.', input: z.object({}), call: (api: ApiClient) => api.get('/v1/bots') },
  { name: 'get_bot', level: 'read', readOnly: true, description: 'Xem một bot, kèm chỉ dẫn.', input: z.object({ botId: id }), call: (api: ApiClient, a: any) => api.get(`/v1/bots/${enc(a.botId)}`) },
  { name: 'list_channels', level: 'read', readOnly: true, description: 'Kênh của space (Telegram, Zalo, Messenger…).', input: z.object({}), call: (api: ApiClient) => api.get('/v1/channels') },
  { name: 'list_conversations', level: 'read', readOnly: true, description: 'Hội thoại của anh (chat với bot và hội thoại API).', input: z.object({ botId: id.optional(), kind: z.enum(['bot', 'api']).optional(), cursor: z.string().optional() }), call: (api: ApiClient, a: any) => api.get(`/v1/conversations${q(a)}`) },
  { name: 'read_conversation', level: 'read', readOnly: true, description: 'Đọc tin nhắn của một hội thoại, mới nhất trước, theo trang.', input: z.object({ conversationId: id, cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() }), call: (api: ApiClient, a: any) => api.get(`/v1/conversations/${enc(a.conversationId)}/messages${q({ cursor: a.cursor, limit: a.limit })}`) },
  { name: 'search_transcripts', level: 'read', readOnly: true, description: 'Tìm chữ trong tin nhắn, mới trước. Còn `cursor` thì gọi lại để tìm tiếp tin cũ hơn.', input: z.object({ q: z.string().min(2).max(200), botId: id.optional(), cursor: z.string().optional() }), call: (api: ApiClient, a: any) => api.get(`/v1/search${q(a)}`) },
  { name: 'get_run', level: 'read', readOnly: true, description: 'Trạng thái một lượt chạy.', input: z.object({ runId: id }), call: (api: ApiClient, a: any) => api.get(`/v1/runs/${enc(a.runId)}`) },
  { name: 'list_tasks', level: 'read', readOnly: true, description: 'Việc của một bot.', input: z.object({ botId: id, state: z.enum(['open', 'done']).optional() }), call: (api: ApiClient, a: any) => api.get(`/v1/tasks${q(a)}`) },
  { name: 'send_task', level: 'run', readOnly: false, description: 'Giao việc cho bot. Trả runId và conversationId; dùng wait_run để chờ kết quả. Gửi lại conversationId để nói tiếp.', input: z.object({ botId: id, input: z.string().min(1).max(20_000), conversationId: id.optional() }), call: (api: ApiClient, a: any) => api.post(`/v1/bots/${enc(a.botId)}/runs`, { input: a.input, ...(a.conversationId ? { conversationId: a.conversationId } : {}) }) },
  { name: 'wait_run', level: 'run', readOnly: true, description: 'Chờ lượt chạy xong, tối đa 50 giây mỗi lần gọi; chưa xong thì gọi lại. needs_input nghĩa là bot chờ người xử lý trên web (actionUrl).', input: z.object({ runId: id, team: z.boolean().optional() }), call: (api: ApiClient, a: any) => {
    return api.get(`/v1/runs/${enc(a.runId)}?wait=50${a.team ? '&waitFor=team' : ''}`)
  } },
  { name: 'stop_run', level: 'run', readOnly: false, description: 'Ngắt lượt chạy do khoá này tạo.', input: z.object({ runId: id }), call: (api: ApiClient, a: any) => api.post(`/v1/runs/${enc(a.runId)}/stop`) },
  { name: 'new_session', level: 'run', readOnly: false, description: 'Mở phiên mới cho một hội thoại (chat với bot hoặc hội thoại API của anh). Bot vẫn nhớ memory và tìm được lịch sử cũ.', input: z.object({ conversationId: id }), call: (api: ApiClient, a: any) => api.post(`/v1/conversations/${enc(a.conversationId)}/new-session`) },
  { name: 'create_bot', level: 'manage', readOnly: false, description: 'Tạo bot mới (luôn ở chế độ Hỏi).', input: z.object({ name: z.string().min(1).max(60), description: z.string().max(200).optional(), instructions: z.string().max(20_000).optional() }), call: (api: ApiClient, a: any) => api.post('/v1/bots', a) },
  { name: 'update_bot', level: 'manage', readOnly: false, description: 'Sửa tên, mô tả, chỉ dẫn hoặc model của bot.', input: z.object({ botId: id, name: z.string().min(1).max(60).optional(), description: z.string().max(200).optional(), instructions: z.string().max(20_000).optional(), model: z.object({ credentialId: id, modelId: z.string().min(1).max(120) }).optional() }), call: (api: ApiClient, a: any) => { const { botId, ...rest } = a; return api.patch(`/v1/bots/${enc(botId)}`, rest) } },
  { name: 'update_channel', level: 'manage', readOnly: false, description: 'Đổi bot mặc định của kênh.', input: z.object({ channelId: id, defaultBotId: id.nullable() }), call: (api: ApiClient, a: any) => api.patch(`/v1/channels/${enc(a.channelId)}`, { defaultBotId: a.defaultBotId }) },
  { name: 'create_task', level: 'manage', readOnly: false, description: 'Thêm việc cho bot.', input: z.object({ botId: id, title: z.string().min(1).max(500), note: z.string().max(2000).optional() }), call: (api: ApiClient, a: any) => api.post('/v1/tasks', a) },
  { name: 'update_task', level: 'manage', readOnly: false, description: 'Sửa việc hoặc đánh dấu xong.', input: z.object({ taskId: id, botId: id, title: z.string().min(1).max(500).optional(), note: z.string().max(2000).nullable().optional(), state: z.enum(['open', 'done']).optional() }), call: (api: ApiClient, a: any) => { const { taskId, ...rest } = a; return api.patch(`/v1/tasks/${enc(taskId)}`, rest) } },
  { name: 'apply_team', level: 'manage', readOnly: false, description: 'Áp đội từ nội dung tệp aris.team (NC10). Mặc định chỉ xem trước; đặt dryRun false để tạo.', input: z.object({ file: z.string().min(1), dryRun: z.boolean().default(true) }), call: (api: ApiClient, a: any) => api.post('/v1/teams/apply', a) },
] as const satisfies ReadonlyArray<{ name: string; level: ApiKeyLevel; readOnly: boolean; description: string; input: z.ZodObject; call: (api: ApiClient, a: any) => Promise<unknown> }>

/** JSON gọn, tối đa `max` ký tự; dài hơn thì cắt và nhắc cursor trang sau (nếu có). */
export function capText(v: unknown, max = 20_000): string {
  const s = JSON.stringify(v, null, 1)
  if (s.length <= max) return s
  const cursor = (v as { cursor?: unknown })?.cursor
  return `${s.slice(0, max)}\n…(đã cắt, còn ${s.length - max} ký tự${cursor ? `; gọi lại với cursor "${String(cursor)}" để đọc trang sau` : '; thu hẹp yêu cầu bằng limit hoặc cursor'})`
}

export function buildMcp(api: ApiClient, level: ApiKeyLevel): McpServer {
  const server = new McpServer({ name: 'aris', version: '1.0.0' })
  for (const t of MCP_TOOLS) {
    if (!levelAllows(level, t.level)) continue
    server.registerTool(t.name, { description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.readOnly, destructiveHint: false } }, async (args: any) => {
      try { return { content: [{ type: 'text' as const, text: capText(await t.call(api, args ?? {})) }] } }
      catch (e) { return { isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] } }
    })
  }
  return server
}

export async function runMcp(api: ApiClient): Promise<void> {
  const me = await api.get<{ key: { level: ApiKeyLevel } }>('/v1/me')
  await buildMcp(api, me.key.level).connect(new StdioServerTransport())
  await new Promise<void>((resolve) => process.stdin.on('close', resolve))
}
