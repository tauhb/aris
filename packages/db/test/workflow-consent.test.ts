// NC24 Task 9: khoá đồng ý, lần chạy ghi/đọc đồng ý; run_as đổi thì đồng ý cũ không còn hiệu lực.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import { consentCovers, createDb, insertRun, newWrappedSpaceKey, parseConsent, runMigrations, schema, stableJson, writeKeyOf, writeSig, writesOf, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>
const st = (id: string, kind: string, config: unknown, name = id) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const call = (id: string, op: string, opKind: string, via: unknown = { kind: 'mine' }) => st(id, 'connector.call', { connectorId: 'cn1', via, op, opKind, args: {} })
const graph = { steps: [st('s_aaaaaaa1', 'trigger.manual', { fields: [] }), call('s_aaaaaaa2', 'ghi', 'write'), call('s_aaaaaaa3', 'doc', 'read'), call('s_aaaaaaa4', 'gui', 'write', { kind: 'shared', connectionId: 'k1' })], edges: [] } as unknown as Graph
const wf = async (id: string) => (await sys.select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!
const run = async (w: string, o: Partial<Parameters<typeof insertRun>[2]> = {}) => sys.transaction(async (tx) =>
  insertRun(tx, master, { workflow: await wf(w), versionId: null, graphSnapshot: graph, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', ...o }))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  const items = writesOf(graph).map((w) => ({ key: w.key, sig: w.sig }))
  await sys.insert(schema.workflow).values({ id: 'w1', orgId: 'o1', spaceId: 's1', name: 'A', draft: graph, createdBy: 'u1', runAs: 'u1', status: 'on', consent: { userId: 'u1', items } })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('writesOf: chỉ bước ghi; khoá khác nhau theo nguồn, thao tác, kết nối; không phụ thuộc thứ tự khoá JSON', () => {
  const w = writesOf(graph)
  expect(w.map((x) => [x.stepId, x.op])).toEqual([['s_aaaaaaa2', 'ghi'], ['s_aaaaaaa4', 'gui']])
  expect(new Set(w.map((x) => x.key)).size).toBe(2)
  expect(writeKeyOf({ connectorId: 'cn1', via: { kind: 'shared', connectionId: 'k1' }, op: 'gui' })).toBe(w[1]!.key)
  expect(writeKeyOf({ connectorId: 'cn1', via: { connectionId: 'k1', kind: 'shared' }, op: 'gui' })).toBe(w[1]!.key)
  expect(writeKeyOf({ connectorId: 'cn1', via: { kind: 'shared', connectionId: 'k2' }, op: 'gui' })).not.toBe(w[1]!.key)
  expect(writeKeyOf({ connectorId: 'cn2', via: { kind: 'mine' }, op: 'ghi' })).not.toBe(w[0]!.key)
})

test('chạy tay: ghi đồng ý trong lời gọi vào lần chạy theo người bấm; không đồng ý thì danh sách rỗng', async () => {
  const items = writesOf(graph).map((x) => ({ key: x.key, sig: x.sig }))
  const r = await run('w1', { consent: items, runAs: 'u2' })
  expect(parseConsent(r.consent)).toEqual({ userId: 'u2', items })
  expect(parseConsent((await run('w1', { runAs: 'u2' })).consent)).toEqual({ userId: 'u2', items: [] })
})

test('kích hoạt tự động: chụp đồng ý đã lưu của workflow; chạy thử không có', async () => {
  const items = writesOf(graph).map((x) => ({ key: x.key, sig: x.sig }))
  expect(parseConsent((await run('w1', { trigger: 'form' })).consent)).toEqual({ userId: 'u1', items })
  expect((await run('w1', { mode: 'test' })).consent).toBeNull()
})

test('consentCovers: đúng người và đúng khoá băm lại từ đồ; đổi run_as, khoá giả, thao tác khác, chữ ký khác đều không qua', async () => {
  const items = writesOf(graph).map((x) => ({ key: x.key, sig: x.sig }))
  const sig = writesOf(graph)[0]!.sig
  const ok = await run('w1', { trigger: 'form' })
  const step = { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' }
  expect(consentCovers(ok, step, sig)).toBe(true)
  expect(consentCovers(ok, step, 'sig-la')).toBe(false)
  expect(consentCovers({ ...ok, runAs: 'u2' }, step, sig)).toBe(false)
  expect(consentCovers({ ...ok, consent: { userId: 'u1', items: [{ key: 'giả', sig }] } }, step, sig)).toBe(false)
  expect(consentCovers(ok, { ...step, op: 'xoa' }, sig)).toBe(false)
  expect(consentCovers(ok, { ...step, connectorId: 'cn2' }, sig)).toBe(false)
  expect(consentCovers({ consent: null, runAs: 'u1', versionId: null }, step, sig)).toBe(false)
  expect(consentCovers({ consent: { userId: 'u2', items }, runAs: 'u1', versionId: null }, step, sig)).toBe(false)
})

test('đồng ý dạng cũ chỉ phủ đúng phiên bản', () => {
  const key = writeKeyOf({ connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' })
  const call = { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' }
  const run = (versionId: string | null, consentVersion: string | null = 'v1') => ({ consent: { userId: 'u', keys: [key], versionId: consentVersion }, runAs: 'u', versionId })
  expect(consentCovers(run('v1'), call, 'bat-ky')).toBe(true)
  expect(consentCovers(run('v2'), call, 'bat-ky')).toBe(false)
  expect(consentCovers(run(null, null), call, 'bat-ky')).toBe(false) // thiếu mã bản: không bao giờ phủ
  expect(consentCovers({ consent: { userId: 'u', keys: ['khac'], versionId: 'v1' }, runAs: 'u', versionId: 'v1' }, call, 'x')).toBe(false)
  expect(parseConsent({ userId: 'u', keys: [key], versionId: 'v1' })).toEqual({ userId: 'u', items: [{ key, sig: null }], versionId: 'v1' })
})

test('writeSig: chỉ theo khoá và tham số; đổi tên bước hay vị trí không đổi; đổi một tham số thì đổi', () => {
  const key = writeKeyOf({ connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' })
  const a = { config: { args: { to: 'a', n: 1 } } }
  expect(writeSig(key, a)).toBe(writeSig(key, { config: { args: { n: 1, to: 'a' } } }))
  expect(writeSig(key, a)).not.toBe(writeSig(key, { config: { args: { to: 'a', n: 2 } } }))
  expect(writeSig(key, a)).not.toBe(writeSig('khoa-khac', a))
  expect(writeSig(key, undefined)).toBe(writeSig(key, { config: {} }))
  expect(writesOf({ steps: [{ ...call('s_aaaaaaa2', 'ghi', 'write'), name: 'Tên khác' }], edges: [] } as unknown as Graph)[0]!.sig).toBe(writesOf(graph)[0]!.sig)
})

test('stableJson: khoá sắp xếp, bỏ khoá undefined, ổn định theo thứ tự khoá', () => {
  expect(stableJson({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe('{"a":[2,{"d":1}],"b":1}')
  expect(stableJson(undefined)).toBe('null')
})

test('migration 0096: đồng ý dạng keys được điền versionId từ bản hiện hành', async () => {
  const [v] = await sys.insert(schema.workflowVersion).values({ id: 'v-mig1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', version: 1, graph, publishedBy: 'u1' }).returning()
  await sys.update(schema.workflow).set({ currentVersionId: v!.id }).where(eq(schema.workflow.id, 'w1'))
  // chạy lại đúng câu UPDATE của migration trên dữ liệu dạng cũ
  const sql = (await import('node:fs')).readFileSync(new URL('../drizzle/0096_nc25a_workflow.sql', import.meta.url), 'utf8')
  const stmts = sql.split('--> statement-breakpoint').map((x) => x.replace(/^(\s*--[^\n]*\n)+/, '').trim()).filter((x) => /^UPDATE/i.test(x))
  expect(stmts.length).toBeGreaterThanOrEqual(2)
  await sys.update(schema.workflow).set({ consent: { userId: 'u1', keys: ['k1'] } }).where(eq(schema.workflow.id, 'w1'))
  const r = await run('w1', { trigger: 'form', versionId: 'v-mig1' })
  await sys.update(schema.workflowRun).set({ consent: { userId: 'u1', keys: ['k1'] } }).where(eq(schema.workflowRun.id, r.id))
  const { sql: raw } = await import('drizzle-orm')
  for (const st of stmts) await sys.execute(raw.raw(st))
  expect((await wf('w1')).consent).toEqual({ userId: 'u1', keys: ['k1'], versionId: 'v-mig1' })
  expect((await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.id)))[0]!.consent).toEqual({ userId: 'u1', keys: ['k1'], versionId: 'v-mig1' })
  // lần chạy dở có version_id thật: đồng ý dạng cũ phủ đúng khoá, bản khác thì không
  const row = (await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.id)))[0]!
  const k = writesOf(graph)[0]!
  expect(consentCovers({ ...row, consent: { ...(row.consent as object), keys: [k.key] } }, { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' }, 'x')).toBe(true)
  expect(consentCovers({ ...row, versionId: 'v-khac', consent: { ...(row.consent as object), keys: [k.key] } }, { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' }, 'x')).toBe(false)
})
