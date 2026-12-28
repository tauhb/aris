import { render, screen, within } from '@testing-library/react'
import type { Message } from '@aris/contracts'
import { expect, test } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { officeKind, officeSets } from '../src/shell/OfficeFiles.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
let seq = 0
const base = (id: string, role: 'user' | 'bot', runId: string | null) => ({ id, seq: ++seq, role, runId, createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null })
const text = (id: string, role: 'user' | 'bot', t: string, runId: string | null = 'r1') => ({ ...base(id, role, runId), blocks: [{ type: 'text', text: t }] }) as unknown as Message
const file = (id: string, name: string, mime: string, size: number, runId: string | null = 'r1', role: 'user' | 'bot' = 'bot') =>
  ({ ...base(id, role, runId), blocks: [{ type: 'file', fileId: `f-${id}`, name, mime, size }] }) as unknown as Message

const show = (messages: Message[]) => render(<Transcript botName="Tín" botMascot="tin" state={{ ...emptyThread, loaded: true, messages }} />)

test('officeKind theo MIME hoặc đuôi', () => {
  expect(officeKind({ name: 'a.docx', mime: DOCX })).toBe('Word')
  expect(officeKind({ name: 'a.xlsx', mime: 'application/octet-stream' })).toBe('Excel')
  expect(officeKind({ name: 'a.pptx', mime: PPTX })).toBe('PowerPoint')
  expect(officeKind({ name: 'a.pdf', mime: 'application/pdf' })).toBeNull()
})

test('lượt bot gửi ảnh trang + .docx + .pdf: gộp một chỗ; ảnh hiện như ảnh, Word là nút tải tên và cỡ, PDF có "Mở PDF" tab mới', () => {
  const { container } = show([
    file('u1', 'hop-dong-mua-ban-ap-2026.docx', DOCX, 86 * 1024, null, 'user'),
    text('u2', 'user', 'Sửa điều 5 rồi gửi chị bản Word.', null),
    text('b1', 'bot', 'Em sửa điều 5 và lưu thành bản mới. Kèm bản xem trang đầu và PDF.'),
    file('b2', 'trang-1.png', 'image/png', 40_000),
    file('b3', 'hop-dong-mua-ban-ap-2026-sua.docx', DOCX, 87 * 1024),
    file('b4', 'hop-dong-mua-ban-ap-2026-sua.pdf', 'application/pdf', 112 * 1024),
  ])
  const sets = container.querySelectorAll('.ofs')
  expect(sets).toHaveLength(1)
  const set = sets[0] as HTMLElement
  expect(set.closest('#msg-b2')).toBeTruthy()
  expect(container.querySelector('#msg-b3')).toBeNull()
  const img = within(set).getByRole('img', { name: 'trang-1.png' }) as HTMLImageElement
  expect(img.getAttribute('src')).toBe('/api/files/f-b2')
  const word = within(set).getByRole('link', { name: 'Tải hop-dong-mua-ban-ap-2026-sua.docx' })
  expect(word.getAttribute('download')).toBe('hop-dong-mua-ban-ap-2026-sua.docx')
  expect(word.textContent).toContain('Word · 87 KB')
  const pdf = within(set).getByRole('link', { name: 'Mở PDF hop-dong-mua-ban-ap-2026-sua.pdf' })
  expect(pdf.textContent).toBe('Mở PDF')
  expect(pdf.getAttribute('href')).toBe('/api/files/f-b4?view=1')
  expect(pdf.getAttribute('target')).toBe('_blank')
  expect(pdf.getAttribute('rel')).toContain('noopener')
  expect(set.textContent).toContain('PDF · 112 KB')
  // Tệp người gửi vẫn là chip thường.
  expect(container.querySelector('.file-chip')?.textContent).toContain('hop-dong-mua-ban-ap-2026.docx')
})

test('ảnh bảng + .xlsx; .pptx một mình; không có tệp Office thì giữ cách hiện cũ', () => {
  const { container } = show([
    file('x1', 'bang.png', 'image/png', 30_000, 'r2'),
    file('x2', 'cong-no-thang-10.xlsx', XLSX, 24 * 1024, 'r2'),
    text('t', 'bot', 'Xong.', 'r2'),
    file('p1', 'gioi-thieu.pptx', PPTX, 2 * 1024 * 1024, 'r3'),
    file('i1', 'anh.png', 'image/png', 10, 'r4'),
    file('i2', 'bao-cao.pdf', 'application/pdf', 2048, 'r4'),
  ])
  const sets = [...container.querySelectorAll('.ofs')] as HTMLElement[]
  expect(sets).toHaveLength(2)
  expect(within(sets[0]!).getByRole('img', { name: 'bang.png' })).toBeTruthy()
  expect(within(sets[0]!).getByRole('link', { name: 'Tải cong-no-thang-10.xlsx' }).textContent).toContain('Excel · 24 KB')
  expect(within(sets[1]!).getByRole('link', { name: 'Tải gioi-thieu.pptx' }).textContent).toContain('PowerPoint · 2 MB')
  // r4 không có tệp Office: ảnh và chip PDF như trước.
  expect(container.querySelector('#msg-i1 .att-img')).toBeTruthy()
  expect(container.querySelector('#msg-i2 .file-chip')?.getAttribute('download')).toBe('bao-cao.pdf')
  expect(screen.queryByRole('link', { name: /^Mở PDF bao-cao/ })).toBeNull()
})

test('officeSets: chỉ gộp tin chỉ có tệp, liền nhau, cùng lượt', () => {
  const ms = [file('a', 'a.docx', DOCX, 1, 'r1'), file('b', 'b.pdf', 'application/pdf', 1, 'r1'), file('c', 'c.png', 'image/png', 1, 'r2'), file('d', 'd.xlsx', XLSX, 1, 'r2')]
  const s = officeSets(ms)
  expect([...s.start.keys()]).toEqual(['a', 'c'])
  expect(s.start.get('a')!.map((f) => f.name)).toEqual(['a.docx', 'b.pdf'])
  expect([...s.hidden]).toEqual(['b', 'd'])
})
