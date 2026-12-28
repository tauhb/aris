import { readJsonLimited } from '@aris/contracts/model-egress'
import { credentialsForSpace, directlyCallable, open, schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import { callModel } from '../model-call.ts'
import { recordUsage, usageFromCompletion, holdBudget } from '../usage.ts'

/** Bot có dùng model nhận được ảnh không (credential.vision_models). */
/** Một ảnh chụp màn hình cỡ thường tốn khoảng chừng này ký tự quy đổi. */
const IMAGE_CHARS = 6000

export async function botHasVision(db: Db, botId: string): Promise<boolean> {
  const [b] = await db.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b?.modelProvider || !b.modelId) return false
  const c = (await credentialsForSpace(db, b.orgId, b.spaceId)).find((x) => x.id === b.modelProvider)
  return !!c?.visionModels.includes(b.modelId)
}

const ASK = 'Tả màn hình này cho một trợ lý không nhìn được: các vùng chính, chữ quan trọng, nút bấm và ô nhập kèm vị trí xấp xỉ (x,y trên 1024×640). Ngắn gọn, tiếng Việt.'

/**
 * Mắt phụ: nhờ một model có thị giác của tổ chức tả ảnh thành chữ, cho bot dùng model không nhận ảnh.
 * ARIS_VISION_MODEL (`<credentialId>/<model>`) chọn model cố định; không có thì lấy model có thị giác đầu tiên của tổ chức.
 */
export async function describeImage(d: { db: Db; master: Buffer; fetch?: typeof fetch }, botId: string, jpegB64: string): Promise<string> {
  const [b] = await d.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) return 'Không xem được ảnh.'
  const creds = (await credentialsForSpace(d.db, b.orgId, b.spaceId)).filter(directlyCallable)
  const pref = process.env.ARIS_VISION_MODEL
  let pick: { cred: (typeof creds)[number]; model: string } | undefined
  if (pref) {
    const [cid, model] = [pref.slice(0, pref.indexOf('/')), pref.slice(pref.indexOf('/') + 1)]
    const cred = creds.find((c) => c.id === cid)
    if (cred) pick = { cred, model }
  }
  pick ??= creds.flatMap((cred) => cred.visionModels.map((model) => ({ cred, model })))[0]
  if (!pick) return 'Không xem được ảnh: tổ chức chưa có model nhận ảnh. Dùng browser_snapshot để đọc trang dạng chữ.'
  const key = open(d.master, pick.cred.apiKey, `model_credential:${pick.cred.id}`)
  // Ảnh không tính theo độ dài: giữ thêm một mức cố định cho nó.
  const hold = await holdBudget(d.db, { orgId: b.orgId, botId: b.id, model: `${pick.cred.id}/${pick.model}`, inputChars: ASK.length + IMAGE_CHARS, maxOutput: 2000 })
  if (!hold) return 'Không xem được ảnh: đã chạm trần chi tiêu.'
  try {
    const r = await (d.fetch ?? callModel)(`${pick.cred.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: pick.model, max_tokens: 2000, messages: [{ role: 'user', content: [
        { type: 'text', text: ASK }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpegB64}` } }] }] }),
    })
    if (!r.ok) return `Không xem được ảnh: model ${pick.model} trả lỗi ${r.status}.`
    // Model có suy luận có thể tiêu hết token vào phần suy luận; khi đó dùng phần suy luận làm mô tả.
    // Server model do thành viên chọn: đọc có giới hạn dung lượng, không r.json() nuốt hết vào bộ nhớ runtime dùng chung.
    const j = await readJsonLimited<{ usage?: Record<string, any>; choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> }>(r as never)
    const tokens = usageFromCompletion(j)
    if (tokens) await recordUsage(d.db, { orgId: b.orgId, spaceId: b.spaceId, botId: b.id, kind: 'vision', model: `${pick.cred.id}/${pick.model}`, callId: hold.callId, ...tokens })
    const msg = j.choices?.[0]?.message
    const text = msg?.content?.trim() || msg?.reasoning_content?.trim()
    if (!text) return `Không xem được ảnh: ${pick.model} không trả mô tả. Dùng browser_snapshot để đọc trang dạng chữ.`
    return `(Mô tả màn hình do ${pick.model} xem hộ)\n${text}`
  } catch (e) {
    return `Không xem được ảnh: ${(e as Error).message}`
  } finally { await hold.release() }
}
