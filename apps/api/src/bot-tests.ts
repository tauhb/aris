// RPC `bots.tests.*` (NC16): bộ câu thử của bot và lần chạy so sánh bản ứng viên với bản đang dùng.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { createTestCase, finishTestRun, listTestCases, removeTestCase, reorderTestCases, schema, startTestRun, testRunStatus, updateTestCase } from '@aris/db'
import type { BotTestCaseInput } from '@aris/contracts'
import { botFor, rpcFail, type VCtx } from './bot-version-common.ts'

async function caseOf(context: VCtx, botId: string, id: string): Promise<void> {
  const [c] = await context.deps.systemDb.select({ id: schema.botTestCase.id }).from(schema.botTestCase).where(and(eq(schema.botTestCase.id, id), eq(schema.botTestCase.botId, botId)))
  if (!c) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy câu thử' })
}

async function runOf(context: VCtx, botId: string, runId: string): Promise<void> {
  const [r] = await context.deps.systemDb.select({ id: schema.botTestRun.id }).from(schema.botTestRun).where(and(eq(schema.botTestRun.id, runId), eq(schema.botTestRun.botId, botId)))
  if (!r) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy lần chạy' })
}

export async function testsList(context: VCtx, input: { botId: string }) {
  const { bot } = await botFor(context, input.botId)
  return listTestCases(context.deps.systemDb, context.deps.env.masterKey, bot.id)
}

export async function testsCreate(context: VCtx, input: { botId: string; input: BotTestCaseInput; ratingId?: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  if (input.ratingId) {
    // NC20: câu thử từ đánh giá: đánh giá phải của bot này và là 👎.
    const [r] = await context.deps.systemDb.select({ botId: schema.botRating.botId, value: schema.botRating.value }).from(schema.botRating).where(eq(schema.botRating.id, input.ratingId))
    if (!r || r.botId !== bot.id || r.value !== -1) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ thêm được câu thử từ đánh giá 👎 của bot này' })
  }
  return createTestCase(context.deps.systemDb, context.deps.env.masterKey, { botId: bot.id, input: input.input, by: `user:${context.user.id}`, ...(input.ratingId ? { source: 'feedback', ratingId: input.ratingId } : {}) }).catch(rpcFail)
}

export async function testsUpdate(context: VCtx, input: { id: string; botId: string; input: BotTestCaseInput }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  await caseOf(context, bot.id, input.id)
  return updateTestCase(context.deps.systemDb, context.deps.env.masterKey, { id: input.id, input: input.input }).catch(rpcFail)
}

export async function testsRemove(context: VCtx, input: { id: string; botId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  await caseOf(context, bot.id, input.id)
  await removeTestCase(context.deps.systemDb, input.id)
  return { ok: true as const }
}

export async function testsReorder(context: VCtx, input: { botId: string; ids: string[] }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  await reorderTestCases(context.deps.systemDb, { botId: bot.id, ids: input.ids }).catch(rpcFail)
  return { ok: true as const }
}

/** Không có câu thử thì không tạo lần chạy và không gọi runtime. */
export async function testsRun(context: VCtx, input: { botId: string; candidate: 'draft' | { version: number } }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  if (!(await listTestCases(sys, master, bot.id)).length) return { runId: null, caseCount: 0 }
  const r = await startTestRun(sys, master, { botId: bot.id, candidate: input.candidate, by: `user:${context.user.id}` }).catch(rpcFail)
  try {
    await context.deps.runtime.internal('bot-tests/start', { runId: r.runId })
  } catch (e) {
    await finishTestRun(sys, { runId: r.runId, status: 'failed', stopReason: 'runtime' }).catch(() => {})
    rpcFail(e)
  }
  return r
}

export async function testsStatus(context: VCtx, input: { botId: string; runId: string }) {
  const { bot } = await botFor(context, input.botId)
  await runOf(context, bot.id, input.runId)
  return testRunStatus(context.deps.systemDb, context.deps.env.masterKey, input.runId).catch(rpcFail)
}

export async function testsStop(context: VCtx, input: { botId: string; runId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  await runOf(context, bot.id, input.runId)
  await context.deps.runtime.internal('bot-tests/stop', { runId: input.runId }).catch(rpcFail)
  return { ok: true as const }
}
