// apps/api/src/public/manage.ts
import type { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { BotCreate, BotUpdate, ChannelUpdate, TaskCreate, TaskUpdate, TeamApply } from '@aris/contracts/public-api'
import { schema } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { ApiFail } from './errors.ts'
import { botInKeySpace, needLevel, parseBody, pubBot, type V1Ctx, type V1Env } from './guards.ts'

/** Đội nhập qua API lấy đủ chỉ dẫn, model, playbook và lịch (lịch luôn tạm dừng, bot luôn ở chế độ Hỏi). */
const PICK = { instructions: true, models: true, playbooks: true, routines: true }

/** Đổi model đi qua `bots.update` (cột modelProvider/modelId, kèm chuỗi dự phòng và kiểm model dùng được ở space). */
async function applyPatch(c: V1Ctx, id: string, body: { name?: string; mascot?: string; description?: string; instructions?: string; thinking?: string | null; model?: { credentialId: string; modelId: string } }) {
  const { model, ...rest } = body
  const patch: Record<string, unknown> = { ...rest }
  if (model) { patch.modelProvider = model.credentialId; patch.modelId = model.modelId }
  return c.var.rpc.bots.update({ id, patch: patch as never })
}

export function registerManage(app: Hono<V1Env>, deps: AppDeps) {
  app.post('/bots', async (c) => {
    needLevel(c, 'manage')
    const body = await parseBody(c, BotCreate)
    const created = await c.var.rpc.bots.create({ spaceId: c.var.principal.spaceId, name: body.name, ...(body.mascot ? { mascot: body.mascot as never } : {}) })
    const { name: _n, mascot: _m, ...rest } = body
    const b = Object.keys(rest).length ? await applyPatch(c, created.id, rest) : created
    return c.json(pubBot(b, { withInstructions: true }), 201)
  })

  app.patch('/bots/:id', async (c) => {
    needLevel(c, 'manage')
    const b = await botInKeySpace(c, deps, c.req.param('id'))
    const body = await parseBody(c, BotUpdate)
    return c.json(pubBot(await applyPatch(c, b.id, body), { withInstructions: true }))
  })

  app.patch('/channels/:id', async (c) => {
    needLevel(c, 'manage')
    const id = c.req.param('id')
    const [ch] = await deps.systemDb.select({ id: schema.channel.id, spaceId: schema.channel.spaceId }).from(schema.channel).where(eq(schema.channel.id, id))
    if (!ch || ch.spaceId !== c.var.principal.spaceId) throw new ApiFail('not_found', 'Không tìm thấy kênh')
    const body = await parseBody(c, ChannelUpdate)
    if (body.defaultBotId) await botInKeySpace(c, deps, body.defaultBotId)
    await c.var.rpc.channels.update({ channelId: id, patch: { defaultBotId: body.defaultBotId } })
    return c.json({ id, defaultBotId: body.defaultBotId })
  })

  app.post('/tasks', async (c) => {
    needLevel(c, 'manage')
    const body = await parseBody(c, TaskCreate)
    await botInKeySpace(c, deps, body.botId)
    return c.json(await c.var.rpc.openWork.save({ botId: body.botId, title: body.title, note: body.note }), 201)
  })

  app.patch('/tasks/:id', async (c) => {
    needLevel(c, 'manage')
    const body = await parseBody(c, TaskUpdate)
    await botInKeySpace(c, deps, body.botId)
    const id = c.req.param('id')
    let state: 'open' | 'done' | undefined
    if (body.title !== undefined || body.note !== undefined) state = (await c.var.rpc.openWork.save({ botId: body.botId, id, title: body.title, note: body.note })).state
    if (body.state) { await c.var.rpc.openWork.update({ botId: body.botId, id, state: body.state }); state = body.state }
    if (!state) throw new ApiFail('bad_request', 'Không có gì để sửa.')
    return c.json({ id, state })
  })

  app.post('/teams/apply', async (c) => {
    needLevel(c, 'manage')
    const body = await parseBody(c, TeamApply)
    const spaceId = c.var.principal.spaceId
    const pv = await c.var.rpc.teams.importPreview({ spaceId, file: body.file })
    if (body.dryRun) return c.json({ result: 'preview', preview: pv })
    // NC10 đổi tên bot trùng thành "Tên (2)": tên khác tên khai là bot đã có trong space.
    const existing = pv.bots.filter((b) => b.name !== b.declaredName).map((b) => b.declaredName)
    const missing = pv.bots.filter((b) => b.name === b.declaredName).map((b) => b.declaredName)
    if (existing.length && !missing.length) return c.json({ result: 'skipped', bots: existing })
    if (existing.length) throw new ApiFail('team_partial', `Đội đã có một phần trong space. Đã có: ${existing.join(', ')}. Chưa có: ${missing.join(', ')}.`)
    const unmatched = pv.bots.some((b) => b.models.some((m) => !m.match))
    const first = pv.available[0]
    const fallback = first ? { credentialId: first.credentialId, modelId: first.modelId } : null
    if (unmatched && !fallback) throw new ApiFail('model_unmatched')
    const r = await c.var.rpc.teams.import({ spaceId, file: body.file, pick: PICK, modelMap: {}, fallbackModel: fallback, skillMode: {}, skipBots: [] })
    return c.json({ result: 'created', bots: r.bots, groups: r.groups, skippedRoutines: r.skippedRoutines })
  })
}
