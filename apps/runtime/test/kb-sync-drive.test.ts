import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { startFakeDrive, type FakeDrive, type FakeDriveFile } from '@aris/testkit'
import { ConnectorError, type ConnectorNet } from '../src/connectors/client.ts'
import { driveFileInfo, driveLister, parseDriveLink, type DriveSyncDeps } from '../src/kb/sync/drive.ts'
import { SyncError } from '../src/kb/sync/types.ts'

const FOLDER = 'application/vnd.google-apps.folder', DOC = 'application/vnd.google-apps.document'
const SHEET = 'application/vnd.google-apps.spreadsheet', SLIDES = 'application/vnd.google-apps.presentation'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
let drive: FakeDrive
const net = (): ConnectorNet => ({ timeoutMs: 5_000, maxBytes: 1_000_000, ca: drive.ca, ports: [new URL(drive.url).port].map(Number), lookup: async () => ['127.0.0.1'], isBlocked: () => false, google: { driveApiUrl: drive.url } })
const deps = (tok = 't1', refreshed = 't2'): DriveSyncDeps => ({ token: async () => tok, refresh: async () => refreshed, net: net() })
const root = { fileId: 'root', isFolder: true, recursive: true, name: 'Gốc' }
const R: FakeDriveFile = { id: 'root', name: 'Gốc', mimeType: FOLDER, parents: [] }
const kind = async (p: Promise<unknown>) => { try { await p } catch (e) { expect(e).toBeInstanceOf(SyncError); return (e as SyncError).kind } throw new Error('lẽ ra phải lỗi') }

beforeAll(async () => { drive = await startFakeDrive() })
afterAll(async () => { await drive.close() })
beforeEach(() => { drive.calls.length = 0; drive.requireToken(null); drive.pageSize(1000); drive.set([]) })

test('parse link Drive', () => {
  expect(parseDriveLink('https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjK')).toBe('1AbCdEfGhIjK')
  expect(parseDriveLink('https://drive.google.com/drive/folders/1AbCdEfGhIjK?usp=sharing')).toBe('1AbCdEfGhIjK')
  expect(parseDriveLink('https://drive.google.com/file/d/1AbCdEfGhIjK/view')).toBe('1AbCdEfGhIjK')
  expect(parseDriveLink('https://docs.google.com/document/d/1XyZ0123456789/edit')).toBe('1XyZ0123456789')
  expect(parseDriveLink('https://docs.google.com/spreadsheets/d/1XyZ0123456789/edit#gid=0')).toBe('1XyZ0123456789')
  expect(parseDriveLink('https://docs.google.com/presentation/d/1XyZ0123456789/edit')).toBe('1XyZ0123456789')
  expect(parseDriveLink('https://drive.google.com/open?id=1AbCdEfGhIjK')).toBe('1AbCdEfGhIjK')
  expect(parseDriveLink('  1AbCdEfGhIjK  ')).toBe('1AbCdEfGhIjK')
  expect(parseDriveLink('https://example.com/x')).toBeNull()
  expect(parseDriveLink('https://evil.com/drive/folders/1AbCdEfGhIjK')).toBeNull()
  expect(parseDriveLink('http://drive.google.com/drive/folders/1AbCdEfGhIjK')).toBeNull()
  expect(parseDriveLink('ngan')).toBeNull()
})

test('liệt kê thư mục con, phân trang, đổi Docs sang Markdown, bỏ ảnh', async () => {
  drive.pageSize(2)
  drive.set([
    { ...R, name: 'Tài liệu nhân sự' },
    { id: 'sub', name: 'Chính sách', mimeType: FOLDER, parents: ['root'] },
    { id: 'd1', name: 'Quy chế lương 2026', mimeType: DOC, parents: ['sub'], version: '7', content: '# Lương' },
    { id: 'p1', name: 'Nội quy.pdf', mimeType: 'application/pdf', parents: ['root'], version: '3', size: 100, content: '%PDF' },
    { id: 'i1', name: 'logo.png', mimeType: 'image/png', parents: ['root'], version: '1' },
    { id: 'b1', name: 'Video.pdf', mimeType: 'application/pdf', parents: ['root'], version: '1', size: 11 * 1024 * 1024 },
  ])
  const l = driveLister({ fileId: 'root', isFolder: true, recursive: true, name: 'Tài liệu nhân sự' }, deps())
  const r = await l.list()
  expect(r.items.map((i) => [i.path, i.version, i.mime])).toEqual([
    ['Chính sách/Quy chế lương 2026', '7', 'text/markdown'], ['Nội quy.pdf', '3', 'application/pdf']])
  expect(r.skipped).toBe(1)
  expect(r.failed).toEqual([{ title: 'Video.pdf', reason: 'Tệp lớn hơn 10 MB, bỏ qua.', externalId: 'b1' }])
  expect(r.complete).toBe(true)
  expect(r.items[0]!.url).toBe('https://drive.google.com/file/d/d1/view')
  expect((await l.download(r.items[0]!)).data.toString()).toBe('# Lương')
  expect(drive.calls.some((c) => c.path.endsWith('/d1/export') && c.query.mimeType === 'text/markdown')).toBe(true)
  expect((await l.download(r.items[1]!)).data.toString()).toBe('%PDF')
  expect(drive.calls.some((c) => c.path.endsWith('/p1') && c.query.alt === 'media')).toBe(true)
  // Phân trang: thư mục gốc có 4 mục, pageSize 2 → ít nhất 2 trang.
  expect(drive.calls.filter((c) => c.path === '/drive/v3/files' && c.query.q === "'root' in parents and trashed = false").length).toBe(2)
})

test('Sheets, Slides xuất Office; tệp octet-stream nhận theo đuôi; thư mục con không đệ quy khi recursive=false', async () => {
  drive.set([R,
    { id: 's1', name: 'Bảng', mimeType: SHEET, parents: ['root'], version: '2', content: 'xl' },
    { id: 'sl1', name: 'Trình chiếu', mimeType: SLIDES, parents: ['root'], version: '2', content: 'pp' },
    { id: 'o1', name: 'a.docx', mimeType: 'application/octet-stream', parents: ['root'], md5Checksum: 'abc', content: 'dx' },
    { id: 'o2', name: 'b.bin', mimeType: 'application/octet-stream', parents: ['root'], md5Checksum: 'abd' },
    { id: 'sub', name: 'Con', mimeType: FOLDER, parents: ['root'] },
    { id: 'x', name: 'x.txt', mimeType: 'text/plain', parents: ['sub'], modifiedTime: '2026-01-01T00:00:00Z' },
  ])
  const r = await driveLister({ ...root, recursive: false }, deps()).list()
  expect(r.items.map((i) => [i.path, i.version, i.mime])).toEqual([
    ['Bảng', '2', XLSX], ['Trình chiếu', '2', PPTX], ['a.docx', 'abc', DOCX]])
  expect(r.skipped).toBe(1)
  expect(r.complete).toBe(true)
})

test('đệ quy giới hạn độ sâu: thư mục sâu hơn thì danh sách không đủ', async () => {
  const fs: FakeDriveFile[] = [R]
  let parent = 'root'
  for (let i = 0; i < 12; i++) { fs.push({ id: `f${i}`, name: `d${i}`, mimeType: FOLDER, parents: [parent] }); parent = `f${i}` }
  fs.push({ id: 'deep', name: 'sau.txt', mimeType: 'text/plain', parents: ['f2'], version: '1' })
  fs.push({ id: 'toosoon', name: 'qua-sau.txt', mimeType: 'text/plain', parents: ['f11'], version: '1' })
  drive.set(fs)
  const r = await driveLister(root, deps()).list()
  expect(r.items.map((i) => i.path)).toEqual(['d0/d1/d2/sau.txt'])
  expect(r.complete).toBe(false)
})

test('Docs xuất Markdown bị từ chối thì lùi sang DOCX', async () => {
  drive.set([R, { id: 'd1', name: 'Doc', mimeType: DOC, parents: ['root'], version: '1', content: 'docx-bytes', failExport: ['text/markdown'] }])
  const l = driveLister(root, deps())
  const r = await l.list()
  const d = await l.download(r.items[0]!)
  expect(d.data.toString()).toBe('docx-bytes')
  expect(d.mime).toBe(DOCX)
  expect(drive.calls.filter((c) => c.path.endsWith('/export')).map((c) => c.query.mimeType)).toEqual(['text/markdown', DOCX])
})

test('tệp tải về lớn hơn 10 MB → invalid; tải tệp chưa dò → invalid', async () => {
  drive.set([R, { id: 'p1', name: 'a.pdf', mimeType: 'application/pdf', parents: ['root'], version: '1', size: 100, content: 'x'.repeat(10 * 1024 * 1024 + 5) }])
  const l = driveLister(root, deps())
  const r = await l.list()
  expect(await kind(l.download(r.items[0]!))).toBe('invalid')
  expect(await kind(l.download({ ...r.items[0]!, externalId: 'khac' }))).toBe('invalid')
})

test('quá 500 mục: cắt theo path, không đủ', async () => {
  drive.set([R, ...Array.from({ length: 501 }, (_, i): FakeDriveFile => ({ id: `f${i}`, name: `t${String(i).padStart(3, '0')}.txt`, mimeType: 'text/plain', parents: ['root'], version: '1' }))])
  const r = await driveLister(root, deps()).list()
  expect(r.items).toHaveLength(500)
  expect(r.items[0]!.path).toBe('t000.txt')
  expect(r.items.at(-1)!.path).toBe('t499.txt')
  expect(r.complete).toBe(false)
  expect(r.note).toBe('Nguồn có hơn 500 tệp, chỉ lấy 500')
})

test('đồng bộ một tệp: danh sách đúng tệp đó, đủ', async () => {
  drive.set([{ id: 'p1', name: 'Nội quy.pdf', mimeType: 'application/pdf', parents: ['root'], version: '3', size: 4, content: '%PDF', webViewLink: 'https://drive.google.com/file/d/p1/view?usp=drivesdk' }])
  const l = driveLister({ fileId: 'p1', isFolder: false, recursive: false, name: 'Nội quy.pdf' }, deps())
  const r = await l.list()
  expect(r.complete).toBe(true)
  expect(r.items).toEqual([{ externalId: 'p1', version: '3', title: 'Nội quy.pdf', path: 'Nội quy.pdf', url: 'https://drive.google.com/file/d/p1/view?usp=drivesdk', mime: 'application/pdf', size: 4 }])
  expect((await l.download(r.items[0]!)).data.toString()).toBe('%PDF')
})

test('một tệp đã bị xoá khỏi Drive → gone', async () => {
  expect(await kind(driveLister({ fileId: 'mat', isFolder: false, recursive: false, name: 'x' }, deps()).list())).toBe('gone')
})

test('thư mục gốc không còn → gone, không trả danh sách rỗng', async () => {
  expect(await kind(driveLister(root, deps()).list())).toBe('gone')
})

test('401 thì làm mới token một lần', async () => {
  drive.set([R, { id: 'p1', name: 'a.pdf', mimeType: 'application/pdf', parents: ['root'], version: '1', size: 1 }])
  drive.requireToken('t2')
  const r = await driveLister(root, deps('t1', 't2')).list()
  expect(r.items).toHaveLength(1)
  const auths = drive.calls.map((c) => c.auth)
  expect(auths[0]).toBe('Bearer t1')
  expect(auths[1]).toBe('Bearer t2')
  expect(auths.filter((a) => a === 'Bearer t1')).toHaveLength(1)
})

test('401 sau khi làm mới → SyncError auth', async () => {
  drive.set([R])
  drive.requireToken('zzz')
  expect(await kind(driveLister(root, deps('t1', 't2')).list())).toBe('auth')
  expect(drive.calls.map((c) => c.auth)).toEqual(['Bearer t1', 'Bearer t2'])
})

test('NEEDS_REAUTH từ token hay làm mới → SyncError auth', async () => {
  const reauth = async (): Promise<string> => { throw new ConnectorError('NEEDS_REAUTH') }
  expect(await kind(driveLister(root, { ...deps(), token: reauth }).list())).toBe('auth')
  drive.requireToken('zzz')
  expect(await kind(driveLister(root, { ...deps(), refresh: reauth }).list())).toBe('auth')
})

test('lỗi giữa chừng khi liệt kê: ném (runner không xoá gì)', async () => {
  drive.set([R, { id: 'sub', name: 'Con', mimeType: FOLDER, parents: ['root'] }, { id: 'a', name: 'a.txt', mimeType: 'text/plain', parents: ['root'], version: '1' }])
  drive.requireToken('t1')
  // Gọi 1: lấy thư mục gốc, 2: liệt kê gốc, 3: liệt kê thư mục con. Từ lời gọi thứ 3 Drive từ chối token.
  let n = 0
  const base = net()
  const d: DriveSyncDeps = { ...deps(), net: { ...base, lookup: async (h) => { if (++n === 3) drive.requireToken('zzz'); return base.lookup!(h) } } }
  expect(await kind(driveLister(root, d).list())).toBe('auth')
  expect(n).toBeGreaterThanOrEqual(3)
})

test('driveFileInfo: thư mục, tệp, 404 → gone', async () => {
  drive.set([{ ...R, driveId: 'sd1' }, { id: 'p1', name: 'a.pdf', mimeType: 'application/pdf', parents: ['root'] }])
  expect(await driveFileInfo(deps(), 'root')).toEqual({ id: 'root', name: 'Gốc', isFolder: true, driveId: 'sd1' })
  expect(await driveFileInfo(deps(), 'p1')).toEqual({ id: 'p1', name: 'a.pdf', isFolder: false })
  expect(await kind(driveFileInfo(deps(), 'nope'))).toBe('gone')
  expect(drive.calls[0]!.query).toMatchObject({ supportsAllDrives: 'true', fields: 'id,name,mimeType,driveId' })
})
