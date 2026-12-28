import { existsSync, mkdirSync, mkdtempSync as realMkdtemp, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { dropSearchIndex, hasSearchIndex, removeGroupSession, removeGuestSession, removePersonSession, removePrivateSession, sessionDirName, sessionsRoots, sweepDeletedBots, sweepGroupSessions, sweepPersonSessions } from '../src/session-dirs.ts'

const made: string[] = []
const mkdtempSync = (prefix: string) => { const d = realMkdtemp(prefix); made.push(d); return d }
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

test('mã hoá như dsh', () => {
  expect(sessionDirName('bot-lan#1')).toBe('bot-lan~00231')
  expect(sessionDirName('bot-b1~t1#12')).toBe('bot-b1~007Et1~002312')
})

const seed = (names: string[]) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-sd-'))
  const ws = join(dataDir, 'runners', 'sp1', 'dsh-home', 'sessions', '--ws--')
  for (const n of names) { mkdirSync(join(ws, n), { recursive: true }); writeFileSync(join(ws, n, 'session.v4.jsonl.zstd'), 'x') }
  return { dataDir, ws, at: (n: string) => existsSync(join(ws, n)) }
}

test('xoá mọi segment của một cặp (bot, nhóm), không đụng phiên riêng hay nhóm khác', () => {
  const s = seed(['bot-b1~00231', 'bot-b1~007Et1~00231', 'bot-b1~007Et1~00232', 'bot-b1~007Et2~00231', 'bot-b11~007Et1~00231'])
  expect(removeGroupSession(s.dataDir, 'b1', 't1')).toBe(2)
  expect(s.at('bot-b1~007Et1~00231')).toBe(false)
  expect(s.at('bot-b1~007Et1~00232')).toBe(false)
  expect(s.at('bot-b1~00231')).toBe(true)
  expect(s.at('bot-b1~007Et2~00231')).toBe(true)
  expect(s.at('bot-b11~007Et1~00231')).toBe(true)
})

test('keepFrom giữ segment từ số đó trở lên', () => {
  const s = seed(['bot-b1~007Et1~00231', 'bot-b1~007Et1~00232', 'bot-b1~007Et1~00233'])
  expect(removeGroupSession(s.dataDir, 'b1', 't1', 2)).toBe(1)
  expect(s.at('bot-b1~007Et1~00231')).toBe(false)
  expect(s.at('bot-b1~007Et1~00232')).toBe(true)
  expect(s.at('bot-b1~007Et1~00233')).toBe(true)
})

test('quét: cặp không còn sống thì xoá hết, cặp còn sống giữ segment hiện tại và ngay trước', () => {
  const s = seed(['bot-b1~007Et1~00231', 'bot-b1~007Et1~00232', 'bot-b1~007Et1~00233', 'bot-b2~007Et1~00231', 'bot-b2~00231'])
  const n = sweepGroupSessions(s.dataDir, new Map([['b1~t1', 3]]))
  expect(n).toBe(2)
  expect(s.at('bot-b1~007Et1~00231')).toBe(false)
  expect(s.at('bot-b1~007Et1~00232')).toBe(true)
  expect(s.at('bot-b1~007Et1~00233')).toBe(true)
  expect(s.at('bot-b2~007Et1~00231')).toBe(false)
  expect(s.at('bot-b2~00231')).toBe(true)
})

test('id rỗng hay chứa dấu phân tách không xoá gì', () => {
  const s = seed(['bot-b1~007Et1~00231', 'bot-~007E~00231'])
  expect(removeGroupSession(s.dataDir, '', 't1')).toBe(0)
  expect(removeGroupSession(s.dataDir, 'b1', '')).toBe(0)
  expect(removeGroupSession(s.dataDir, 'b1~t1', 't1')).toBe(0)
  expect(removeGroupSession(s.dataDir, 'b1', 't1', Number.NaN)).toBe(0)
  expect(s.at('bot-b1~007Et1~00231')).toBe(true)
  expect(s.at('bot-~007E~00231')).toBe(true)
})

test('không đi theo liên kết mềm ra ngoài thư mục sessions', () => {
  const s = seed(['bot-b1~007Et1~00231'])
  const outside = mkdtempSync(join(tmpdir(), 'aris-sd-out-'))
  mkdirSync(join(outside, 'giữ'))
  writeFileSync(join(outside, 'giữ', 'f'), 'x')
  // Thư mục session là liên kết mềm: chỉ là tên khớp mẫu, không phải thư mục thật, nên bỏ qua.
  symlinkSync(join(outside, 'giữ'), join(s.ws, 'bot-b1~007Et1~00232'))
  // Thư mục làm việc là liên kết mềm: không coi là gốc sessions.
  const other = mkdtempSync(join(tmpdir(), 'aris-sd-ws-'))
  mkdirSync(join(other, 'bot-b1~007Et1~00233'))
  symlinkSync(other, join(s.dataDir, 'runners', 'sp1', 'dsh-home', 'sessions', '--link--'))
  expect(sessionsRoots(s.dataDir)).toEqual([s.ws])
  expect(removeGroupSession(s.dataDir, 'b1', 't1')).toBe(1)
  expect(existsSync(join(outside, 'giữ', 'f'))).toBe(true)
  expect(existsSync(join(other, 'bot-b1~007Et1~00233'))).toBe(true)
  expect(sweepGroupSessions(s.dataDir, new Map())).toBe(0)
  expect(existsSync(join(outside, 'giữ', 'f'))).toBe(true)
})

test('dataDir chưa có runners thì không làm gì', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-sd-'))
  expect(sessionsRoots(dataDir)).toEqual([])
  expect(removeGroupSession(dataDir, 'b1', 't1')).toBe(0)
  expect(sweepGroupSessions(dataDir, new Map())).toBe(0)
})

test('xoá session riêng của một bot, không đụng session nhóm hay bot khác', () => {
  const s = seed(['bot-b1~00231', 'bot-b1~00232', 'bot-b1~007Et1~00231', 'bot-b11~00231', 'bot-b2~00231'])
  expect(removePrivateSession(s.dataDir, 'b1')).toBe(2)
  expect(s.at('bot-b1~00231')).toBe(false)
  expect(s.at('bot-b1~007Et1~00231')).toBe(true)
  expect(s.at('bot-b11~00231')).toBe(true)
  expect(s.at('bot-b2~00231')).toBe(true)
})

test('id lạ không xoá gì', () => {
  const s = seed(['bot-b1~00231'])
  expect(removePrivateSession(s.dataDir, '')).toBe(0)
  expect(removePrivateSession(s.dataDir, 'b1~t1')).toBe(0)
  expect(removePrivateSession(s.dataDir, 'b1#1')).toBe(0)
  expect(removePrivateSession(s.dataDir, 'b1/..')).toBe(0)
  expect(removeGroupSession(s.dataDir, 'b1', 't#1')).toBe(0)
  expect(s.at('bot-b1~00231')).toBe(true)
})

test('session riêng là liên kết mềm thì không đi theo', () => {
  const s = seed(['bot-b2~00231'])
  const outside = mkdtempSync(join(tmpdir(), 'aris-sd-out-'))
  mkdirSync(join(outside, 'giữ'))
  symlinkSync(join(outside, 'giữ'), join(s.ws, 'bot-b1~00231'))
  expect(removePrivateSession(s.dataDir, 'b1')).toBe(0)
  expect(existsSync(join(outside, 'giữ'))).toBe(true)
})

test('quét bot đã xoá lúc khởi động', () => {
  const s = seed(['bot-b1~00231', 'bot-b2~00231'])
  expect(sweepDeletedBots(s.dataDir, ['b1'])).toBe(1)
  expect(s.at('bot-b2~00231')).toBe(true)
})

test('removePrivateSession xoá thư mục riêng dạng cũ và dạng mới của bot, không đụng nhóm và bot khác', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-dirs-'))
  const root = join(dataDir, 'runners', 's1', 'dsh-home', 'sessions', 'ws')
  const names = ['bot-b1~00231', 'bot-b1~002Bth9~00231', 'bot-b1~002Bth9~00232', 'bot-b1~007Eg1~00231', 'bot-b12~002Bth9~00231', 'bot-b2~00231']
  for (const n of names) mkdirSync(join(root, n), { recursive: true })
  expect(removePrivateSession(dataDir, 'b1')).toBe(3)
  expect(readdirSync(root).sort()).toEqual(['bot-b12~002Bth9~00231', 'bot-b1~007Eg1~00231', 'bot-b2~00231'])
})

test('removePrivateSession xoá cả thư mục phiên khách bot-<bot>~0021<thread>~0023<seg> (GĐ 6D), không đụng bot khác', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-dirs-'))
  const root = join(dataDir, 'runners', 's1', 'dsh-home', 'sessions', 'ws')
  for (const n of ['bot-b1~0021th9~00231', 'bot-b12~0021th9~00231', 'bot-b1~007Eg1~00231']) mkdirSync(join(root, n), { recursive: true })
  expect(removePrivateSession(dataDir, 'b1')).toBe(1)
  expect(readdirSync(root).sort()).toEqual(['bot-b12~0021th9~00231', 'bot-b1~007Eg1~00231'])
})

test('sweepGroupSessions không xoá thư mục riêng của người khác chủ bot', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-dirs-'))
  const root = join(dataDir, 'runners', 's1', 'dsh-home', 'sessions', 'ws')
  mkdirSync(join(root, 'bot-b1~002Bth9~00231'), { recursive: true })
  expect(sweepGroupSessions(dataDir, new Map())).toBe(0)
  expect(readdirSync(root)).toEqual(['bot-b1~002Bth9~00231'])
})

test('removeGuestSession xoá mọi segment của đúng một phiên khách, không đụng phiên khách khác, riêng hay nhóm', () => {
  const s = seed(['bot-b1~0021th9~00231', 'bot-b1~0021th9~00232', 'bot-b1~0021th8~00231', 'bot-b12~0021th9~00231', 'bot-b1~00231', 'bot-b1~007Eth9~00231'])
  expect(removeGuestSession(s.dataDir, 'b1', 'th9')).toBe(2)
  expect(readdirSync(s.ws).sort()).toEqual(['bot-b12~0021th9~00231', 'bot-b1~0021th8~00231', 'bot-b1~00231', 'bot-b1~007Eth9~00231'])
  expect(removeGuestSession(s.dataDir, 'b1', '../x')).toBe(0)
})

test('xoá phiên thì xoá cả kho kết quả cùng tên (riêng, khách, nhóm, quét nhóm)', () => {
  const s = seed(['bot-b1~00231', 'bot-b1~0021g1~00231', 'bot-b1~007Et1~00231', 'bot-b2~007Et1~00231', 'bot-b3~00231'])
  const kho = join(s.dataDir, 'runners', 'sp1', 'dsh-home', 'results')
  for (const n of ['bot-b1~00231', 'bot-b1~0021g1~00231', 'bot-b1~007Et1~00231', 'bot-b2~007Et1~00231', 'bot-b3~00231']) { mkdirSync(join(kho, n), { recursive: true }); writeFileSync(join(kho, n, '1-abcdefgh.txt'), 'x') }
  const has = (n: string) => existsSync(join(kho, n))
  removeGuestSession(s.dataDir, 'b1', 'g1')
  expect(has('bot-b1~0021g1~00231')).toBe(false)
  expect(has('bot-b1~00231')).toBe(true)
  removeGroupSession(s.dataDir, 'b1', 't1')
  expect(has('bot-b1~007Et1~00231')).toBe(false)
  sweepGroupSessions(s.dataDir, new Map())
  expect(has('bot-b2~007Et1~00231')).toBe(false)
  removePrivateSession(s.dataDir, 'b1')
  expect(has('bot-b1~00231')).toBe(false)
  expect(has('bot-b3~00231')).toBe(true)
})

test('removePersonSession: chờ xoá xong mọi segment và kho kết quả của đúng một thread; thread khác, phiên nhóm, phiên khách còn; id lạ không xoá gì', async () => {
  const keep = ['bot-b1~002Bth8~00231', 'bot-b12~002Bth9~00231', 'bot-b1~00231', 'bot-b1~007Eth9~00231', 'bot-b1~0021th9~00231']
  const s = seed(['bot-b1~002Bth9~00231', 'bot-b1~002Bth9~00232', ...keep])
  const kho = join(s.dataDir, 'runners', 'sp1', 'dsh-home', 'results')
  // Kho kết quả còn sót mà thư mục phiên đã mất vẫn phải xoá.
  for (const n of ['bot-b1~002Bth9~00231', 'bot-b1~002Bth9~00233', 'bot-b1~002Bth8~00231']) { mkdirSync(join(kho, n), { recursive: true }); writeFileSync(join(kho, n, '1.txt'), 'x') }
  expect(await removePersonSession(s.dataDir, 'b1', '../x')).toBe(0)
  expect(await removePersonSession(s.dataDir, 'b1', '')).toBe(0)
  expect(await removePersonSession(s.dataDir, 'b1', 'th9')).toBe(3)
  expect(readdirSync(s.ws).sort()).toEqual([...keep].sort())
  expect(readdirSync(kho)).toEqual(['bot-b1~002Bth8~00231'])
})

test('sweepPersonSessions: chỉ xoá thư mục <bot>+<thread> mà thread không còn; tra DB lỗi thì không xoá gì', async () => {
  const names = ['bot-b1~002Bmat~00231', 'bot-b1~002Bcon~00231', 'bot-b1~00231', 'bot-b1~007Emat~00231', 'bot-b1~0021mat~00231']
  const s = seed(names)
  await expect(sweepPersonSessions(s.dataDir, async () => { throw new Error('DB hỏng') })).rejects.toThrow()
  expect(readdirSync(s.ws)).toHaveLength(names.length)
  let asked: string[] = []
  expect(await sweepPersonSessions(s.dataDir, async (ids) => { asked = ids; return ['con'] })).toBe(1)
  expect(asked.sort()).toEqual(['con', 'mat'])
  expect(readdirSync(s.ws).sort()).toEqual(names.filter((n) => n !== 'bot-b1~002Bmat~00231').sort())
})

test('dropSearchIndex: xoá tệp chỉ mục kèm -wal, -shm, -journal của đúng space; không theo dsh-home là liên kết', async () => {
  const s = seed(['bot-b1~00231'])
  const home = join(s.dataDir, 'runners', 'sp1', 'dsh-home')
  const files = ['', '-wal', '-shm', '-journal'].map((x) => join(home, `session-query.sqlite${x}`))
  for (const f of files) writeFileSync(f, 'x')
  expect(hasSearchIndex(s.dataDir, 'sp1')).toBe(true)
  await dropSearchIndex(s.dataDir, 'sp1')
  expect(files.filter((f) => existsSync(f))).toEqual([])
  expect(hasSearchIndex(s.dataDir, 'sp1')).toBe(false)
  const out = mkdtempSync(join(tmpdir(), 'aris-sd-out-'))
  writeFileSync(join(out, 'session-query.sqlite'), 'x')
  mkdirSync(join(s.dataDir, 'runners', 'sp2'))
  symlinkSync(out, join(s.dataDir, 'runners', 'sp2', 'dsh-home'))
  await dropSearchIndex(s.dataDir, 'sp2')
  expect(existsSync(join(out, 'session-query.sqlite'))).toBe(true)
})
