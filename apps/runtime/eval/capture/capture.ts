import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { groupOfThread, listMessages, schema, type Db } from '@aris/db'
import type { RedactCounts, ReplayFile } from '@aris/evals'
import { Redactors } from '../../src/secrets/redact.ts'
import { sessionDirName, sessionsRoots } from '../../src/session-dirs.ts'
import { sessionText } from '../../test/helpers/session-text.ts'
import { buildReplay, type ModelTurn } from './build.ts'
import { parseSessionLog } from './session-log.ts'

/** Thư mục session của một bot trong thread: nhóm `bot-<bot>~007E<thread>~0023<n>`, riêng `bot-<bot>~0023<n>`. */
function sessionDirs(dataDir: string, botId: string, threadId: string, isGroup: boolean): string[] {
  const prefix = isGroup ? `bot-${sessionDirName(botId)}~007E${sessionDirName(threadId)}~0023` : `bot-${sessionDirName(botId)}~0023`
  return sessionsRoots(dataDir).flatMap((r) => readdirSync(r).filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))).map((n) => join(r, n)))
}

export async function captureThread(d: { db: Db; master: Buffer; dataDir: string; threadId: string; name: string; extraNames?: Record<string, string> }): Promise<{ replay: ReplayFile; counts: RedactCounts } | { refused: string }> {
  const [th] = await d.db.select().from(schema.thread).where(eq(schema.thread.id, d.threadId))
  if (!th) return { refused: `không thấy thread ${d.threadId}` }
  const group = await d.db.transaction((tx) => groupOfThread(tx, d.threadId))
  const botIds = group
    ? (await d.db.select({ b: schema.groupMember.botId }).from(schema.groupMember).where(eq(schema.groupMember.groupId, group.id))).map((r) => r.b)
    : th.botId ? [th.botId] : []
  if (!botIds.length) return { refused: 'thread không có bot' }
  const bots = await d.db.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, botIds))
  const botName = new Map(bots.map((b) => [b.id, b.name]))

  const msgs = await d.db.transaction((tx) => listMessages(tx, d.master, { threadId: d.threadId, limit: 200 }))
  const authorIds = [...new Set(msgs.map((m) => m.authorId).filter((x): x is string => !!x))]
  const users = authorIds.length ? await d.db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, authorIds)) : []
  const userName = new Map(users.map((u) => [u.id, u.name]))
  const messages = msgs.filter((m) => m.role === 'user').map((m) => ({ who: (m.authorId && userName.get(m.authorId)) || 'Người dùng', kind: 'nguoi' as const, text: m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('') }))

  const turns: ModelTurn[] = []
  for (const botId of botIds) for (const dir of sessionDirs(d.dataDir, botId, d.threadId, !!group)) turns.push(...parseSessionLog(sessionText(dir), botName.get(botId) ?? botId))

  const redact = await new Redactors({ db: d.db, master: d.master }).forBot(botIds[0]!)
  return buildReplay({ name: d.name, messages, turns, bots: bots.map((b) => b.name), people: users.map((u) => ({ name: u.name, kind: 'nguoi' as const })), extraNames: d.extraNames ?? {}, redactSecrets: (t) => redact(t) })
}
