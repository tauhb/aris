// Việc 4: tệp lớn lưu theo mảnh 1 MiB, mỗi mảnh mã hoá riêng.
import { createHash, randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { CHAT_FILE_BYTES, createDb, FILE_CHUNK_BYTES, listBotFiles, MAX_FILE_BYTES, newWrappedSpaceKey, openFile, purgeBot, purgeFiles, putFile, readFile, runMigrations, saveFile, schema, sealBytes, unwrapSpaceKey, withTenant, type Db, type Tx } from '../src/index.ts'

const master = randomBytes(32)
const u1 = { userId: 'u1', orgId: 'o1' }
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(app, u1, fn)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' }, { id: 'gone', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bỏ' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
/** Nguồn cắt lệch ranh giới mảnh, như luồng mạng. */
async function* pieces(data: Buffer, step = 700_001) { for (let i = 0; i < data.length; i += step) yield data.subarray(i, i + step) }
const save = (data: Buffer, extra: { botId?: string; size?: number; source?: AsyncIterable<Uint8Array> } = {}) =>
  saveFile(run, master, { botId: extra.botId ?? 'b1', name: 'lon.bin', mime: 'application/octet-stream', size: extra.size ?? data.length, createdBy: 'u1', maxBytes: CHAT_FILE_BYTES }, extra.source ?? pieces(data))
const readAll = async (id: string, start?: number, end?: number) => {
  const f = await openFile(run, master, id)
  if (!f) return null
  const out: Buffer[] = []
  for await (const c of f.read(start, end)) out.push(c)
  return Buffer.concat(out)
}
const chunksOf = async (id: string) => (await sys.select({ idx: schema.fileChunk.idx }).from(schema.fileChunk).where(eq(schema.fileChunk.fileId, id))).length
const rowsOf = async (id: string) => (await sys.select({ id: schema.file.id }).from(schema.file).where(eq(schema.file.id, id))).length
const total = async (table: 'file' | 'file_chunk') => Number(((await sys.execute(sql.raw(`select count(*) n from ${table}`))) as unknown as { rows: Array<{ n: string }> }).rows[0]!.n)

test('50 MB đi vòng khớp sha256, cột data để trống, người ngoài space không đọc được', async () => {
  const data = randomBytes(CHAT_FILE_BYTES)
  const meta = await save(data)
  expect(meta).toEqual({ id: expect.any(String), name: 'lon.bin', mime: 'application/octet-stream', size: data.length })
  const [row] = await sys.select().from(schema.file).where(eq(schema.file.id, meta.id))
  expect(row).toMatchObject({ data: '', chunkCount: 50, ready: true })
  expect(await chunksOf(meta.id)).toBe(50)
  expect(sha((await readAll(meta.id))!)).toBe(sha(data))
  expect(sha((await run((tx) => readFile(tx, master, meta.id)))!.data)).toBe(sha(data))
  const other = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(app, { userId: 'u2', orgId: 'o2' }, fn)
  expect(await openFile(other, master, meta.id)).toBeNull()
  expect(await other((tx) => tx.select({ idx: schema.fileChunk.idx }).from(schema.fileChunk))).toEqual([])
})

test('cỡ 0, đúng 1 MiB, 1 MiB + 1; đọc khoảng cắt ngang ranh giới mảnh', async () => {
  for (const [size, n] of [[0, 0], [FILE_CHUNK_BYTES, 1], [FILE_CHUNK_BYTES + 1, 2]] as const) {
    const data = randomBytes(size)
    const meta = await save(data)
    expect(await chunksOf(meta.id)).toBe(n)
    expect((await readAll(meta.id))!.equals(data)).toBe(true)
  }
  const data = randomBytes(3 * FILE_CHUNK_BYTES + 5)
  const meta = await save(data)
  for (const [a, b] of [[FILE_CHUNK_BYTES - 3, FILE_CHUNK_BYTES + 3], [0, 0], [FILE_CHUNK_BYTES, data.length - 1], [data.length - 2, data.length - 1]] as const) {
    expect((await readAll(meta.id, a, b))!.equals(data.subarray(a, b + 1))).toBe(true)
  }
})

test('tráo mảnh, mất mảnh cuối, sửa chunk_count, mảnh chép từ tệp khác: đều bị từ chối', async () => {
  const data = randomBytes(2 * FILE_CHUNK_BYTES + 10)
  const swapped = await save(data)
  await sys.execute(sql`update file_chunk set idx = 9 where file_id = ${swapped.id} and idx = 0`)
  await sys.execute(sql`update file_chunk set idx = 0 where file_id = ${swapped.id} and idx = 1`)
  await sys.execute(sql`update file_chunk set idx = 1 where file_id = ${swapped.id} and idx = 9`)
  await expect(readAll(swapped.id)).rejects.toThrow()

  const cut = await save(data)
  await sys.execute(sql`delete from file_chunk where file_id = ${cut.id} and idx = 2`)
  await expect(readAll(cut.id)).rejects.toThrow('thiếu mảnh')
  await expect(run((tx) => readFile(tx, master, cut.id))).rejects.toThrow('thiếu mảnh')

  const fewer = await save(data)
  await sys.update(schema.file).set({ chunkCount: 2 }).where(eq(schema.file.id, fewer.id))
  await expect(readAll(fewer.id)).rejects.toThrow()

  const a = await save(data), b = await save(data)
  await sys.execute(sql`delete from file_chunk where file_id = ${a.id} and idx = 1`)
  await sys.execute(sql`insert into file_chunk select ${a.id}, idx, org_id, space_id, data from file_chunk where file_id = ${b.id} and idx = 1`)
  await expect(readAll(a.id)).rejects.toThrow()
})

test('putFile vẫn chặn 10 MB; tệp kiểu cũ (nội dung ở data) vẫn đọc được, kể cả theo khoảng', async () => {
  await expect(run((tx) => putFile(tx, master, { botId: 'b1', name: 'to.bin', mime: 'x/y', data: Buffer.alloc(MAX_FILE_BYTES + 1), createdBy: 'u1' }))).rejects.toThrow('10 MB')
  const [k] = await sys.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1'))
  const data = Buffer.from('tệp kiểu cũ')
  await sys.insert(schema.file).values({ id: 'old', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'cu.txt', mime: 'text/plain', size: data.length, data: sealBytes(unwrapSpaceKey(master, k!.wrappedKey, 's1'), data, 'file:old:s1') })
  expect((await readAll('old'))!.equals(data)).toBe(true)
  expect((await readAll('old', 2, 5))!.equals(data.subarray(2, 6))).toBe(true)
})

test('nguồn đứt, thừa byte, thiếu byte, quá trần: không còn dòng nào', async () => {
  const before = [await total('file'), await total('file_chunk')]
  const data = randomBytes(2 * FILE_CHUNK_BYTES)
  async function* broken() { yield data; throw new Error('đứt mạng') }
  await expect(save(data, { size: data.length * 2, source: broken() })).rejects.toThrow('đứt mạng')
  await expect(save(data, { size: data.length - 1 })).rejects.toMatchObject({ code: 'SIZE_MISMATCH' })
  await expect(save(data, { size: data.length + 1 })).rejects.toMatchObject({ code: 'SIZE_MISMATCH' })
  await expect(save(data, { size: CHAT_FILE_BYTES + 1 })).rejects.toMatchObject({ code: 'TOO_LARGE' })
  expect([await total('file'), await total('file_chunk')]).toEqual(before)
})

test('dòng đang tải dở không đọc, không liệt kê được; quá 2 giờ thì bị dọn', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let started!: () => void
  const firstChunk = new Promise<void>((r) => { started = r })
  const data = randomBytes(2 * FILE_CHUNK_BYTES)
  async function* slow() { yield data.subarray(0, FILE_CHUNK_BYTES); started(); await gate; yield data.subarray(FILE_CHUNK_BYTES) }
  const saving = saveFile(run, master, { botId: 'b1', name: 'do-dang.bin', mime: 'x/y', size: data.length, createdBy: null, maxBytes: CHAT_FILE_BYTES }, slow())
  await firstChunk
  const [row] = await sys.select().from(schema.file).where(eq(schema.file.name, 'do-dang.bin'))
  expect(row!.ready).toBe(false)
  expect(await run((tx) => readFile(tx, master, row!.id))).toBeNull()
  expect(await openFile(run, master, row!.id)).toBeNull()
  expect((await run((tx) => listBotFiles(tx, { botId: 'b1', limit: 100 }))).items.map((i) => i.name)).not.toContain('do-dang.bin')
  expect(await purgeFiles(sys, new Date())).toBe(0)
  expect(await purgeFiles(sys, new Date(Date.now() + 2 * 3_600_000 + 60_000))).toBe(1)
  expect([await rowsOf(row!.id), await chunksOf(row!.id)]).toEqual([0, 0])
  release()
  await expect(saving).rejects.toThrow()
})

test('purgeFiles: trong thùng rác đủ 30 ngày thì xoá cả mảnh, chưa đủ thì giữ; xoá bot cũng hết mảnh', async () => {
  const meta = await save(randomBytes(FILE_CHUNK_BYTES + 1))
  const now = new Date()
  await sys.update(schema.file).set({ deletedAt: now, deletedBy: 'u1' }).where(eq(schema.file.id, meta.id))
  expect(await run((tx) => readFile(tx, master, meta.id))).toBeNull()
  expect(await openFile(run, master, meta.id)).toBeNull()
  expect(await purgeFiles(sys, new Date(now.getTime() + 30 * 86_400_000 - 3_600_000))).toBe(0)
  expect(await purgeFiles(sys, new Date(now.getTime() + 30 * 86_400_000))).toBe(1)
  expect([await rowsOf(meta.id), await chunksOf(meta.id)]).toEqual([0, 0])

  const other = await save(randomBytes(10), { botId: 'gone' })
  await sys.transaction((tx) => purgeBot(tx, 'gone'))
  expect([await rowsOf(other.id), await chunksOf(other.id)]).toEqual([0, 0])
})

test('dọn hẳn không xoá tệp vừa được khôi phục ở kết nối khác', async () => {
  const meta = await save(Buffer.from('cu'))
  await sys.update(schema.file).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000), deletedBy: 'u1' }).where(eq(schema.file.id, meta.id))
  const other = createDb(t.ownerUrl)
  const c = await other.pool.connect()
  try {
    await c.query('begin')
    await c.query('update file set deleted_at = null, deleted_by = null where id = $1', [meta.id])
    // Lượt dọn thấy bản cũ (đã xoá) rồi đứng chờ khoá dòng của lượt khôi phục.
    const purge = purgeFiles(sys, new Date())
    await new Promise((r) => setTimeout(r, 500))
    await c.query('commit')
    await purge
  } finally { c.release(); await other.pool.end() }
  expect(await rowsOf(meta.id)).toBe(1)
})

test('tệp đính kèm chưa gửi quá 24 giờ bị dọn; đã gửi và tệp kiểu cũ thì không', async () => {
  const up = (unsent: boolean) => saveFile(run, master, { botId: 'b1', name: 'n.bin', mime: 'application/octet-stream', size: 2, createdBy: 'u1', maxBytes: CHAT_FILE_BYTES, unsent }, pieces(Buffer.from('ab')))
  const [left, sent, fresh] = [await up(true), await up(false), await up(true)]
  const old = new Date(Date.now() - 25 * 3_600_000)
  for (const m of [left, sent]) await sys.update(schema.file).set({ createdAt: old }).where(eq(schema.file.id, m.id))
  await purgeFiles(sys, new Date())
  expect([await rowsOf(left.id), await rowsOf(sent.id), await rowsOf(fresh.id), await chunksOf(left.id)]).toEqual([0, 1, 1, 0])
})
