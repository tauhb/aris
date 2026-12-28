import type { MemoryItem, MemoryScope } from '@aris/db'
import { describe, expect, it } from 'vitest'
import { recallItems, scoreItems, type BookItem } from '../src/memory-relevance.ts'

const today = { bot: '2026-12-20', shared: '2026-12-20' }
let n = 0
const make = (text: string, extra: Partial<MemoryItem> = {}, book: MemoryScope = 'bot'): BookItem => ({ book, item: { id: `i${String(++n).padStart(3, '0')}`, text, at: '2026-09-01T00:00:00.000Z', by: 'bot:b', ...extra } })
const FILLER = ['Máy lạnh vệ sinh ba tháng một lần', 'Nghỉ phép báo trước ba ngày', 'Lương trả ngày năm hằng tháng', 'Camera lưu hình mười bốn ngày', 'Bình chữa cháy kiểm định tháng Năm', 'Văn phòng phẩm đặt chung mỗi tháng', 'Họp giao ban chiều thứ Sáu', 'Logo dùng màu xanh biển']
const books = (...targets: BookItem[]) => [...targets, ...FILLER.map((t) => make(t))]
const texts = (r: Array<{ item: MemoryItem }>) => r.map((e) => e.item.text)
// Câu tìm của `recall_memory` chỉ thêm mục đạt độ phủ; mục khớp đủ từ luôn có.
const recall = (query: string, items: BookItem[]) => recallItems(query, items, today)

describe('scoreItems', () => {
  it('bỏ dấu khớp cả hai chiều, kể cả đ', () => {
    const a = make('Anh Đức đổi địa chỉ giao hàng'), b = make('chi Lan dat coc tien rem')
    expect(texts(recall('anh duc doi dia chi', books(a, b)))).toEqual([a.item.text])
    expect(texts(recall('Chị Lan đặt cọc tiền rèm', books(a, b)))[0]).toBe(b.item.text)
  })

  it('cặp từ liền nhau xếp trên từ lẻ', () => {
    const pair = make('Hợp đồng bảo hành máy bơm'), loose = make('Hành lang cần bảo vệ trông')
    const scored = scoreItems('bảo hành', books(loose, pair), today)
    expect(scored[0]!.item.id).toBe(pair.item.id)
    expect(scored[0]!.score).toBeGreaterThan(scored[1]!.score)
  })

  it('từ hiếm thắng từ phổ biến', () => {
    const rare = make('Zirconia giao sau năm ngày'), common = [1, 2, 3, 4].map((i) => make(`Khách số ${i} hỏi giá`))
    expect(scoreItems('khách zirconia', books(...common, rare), today)[0]!.item.id).toBe(rare.item.id)
  })

  it('mục người dặn và mục mới chỉ đổi thứ tự, không giúp vượt ngưỡng', () => {
    const old = make('Chị Lan thích trà sen'), user = make('Chị Lan thích trà sen', { by: 'user:u' }), recent = make('Chị Lan thích trà sen', { at: '2026-12-19T00:00:00.000Z' })
    const scored = scoreItems('chị Lan thích trà sen', books(old, user, recent), today).slice(0, 3)
    expect(scored.map((s) => s.item.id).at(-1)).toBe(old.item.id)
    expect(new Set(scored.map((s) => s.coverage)).size).toBe(1)
  })

  it('câu rỗng hay chỉ có từ dừng thì không chấm điểm mục nào', () => {
    const a = make('Chị Lan thích trà sen')
    for (const q of ['', '   ', '?!', 'ạ em ơi nhé', 'thế nào vậy']) expect(scoreItems(q, books(a), today), q).toEqual([])
  })

  it('cùng đầu vào ra cùng thứ tự, bằng điểm thì theo sổ và id', () => {
    const a = make('Rèm cuốn màu be'), b = make('Rèm cuốn màu be')
    const ids = (items: BookItem[]) => scoreItems('rèm cuốn', items, today).map((e) => e.item.id)
    expect(ids(books(b, a))).toEqual(ids(books(a, b)))
    expect(ids(books(b, a))).toEqual([a.item.id, b.item.id])
  })

  it('câu dài nhiều ý vẫn tìm được mục được hỏi ở một câu', () => {
    const a = make('Lab Phương Nam đối soát công nợ vào ngày 25 hằng tháng')
    const long = `Chị đang bận quá, tuần này nhiều việc dồn lại không kịp xử lý. Lab Phương Nam đối soát công nợ ngày nào vậy? Còn mấy chuyện khác như sắp xếp bàn ghế, trang trí sảnh, gọi thợ sơn thì để mai tính tiếp, giờ chị phải vào họp ngay rồi.`
    expect(texts(recall(long, books(a)))).toEqual([a.item.text])
  })
})

describe('recallItems', () => {
  const old = (q: string, items: BookItem[]) => items.filter((e) => q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => e.item.text.toLowerCase().includes(t)))

  it('là tập cha của cách khớp cũ, kể cả khi hơn 20 mục khớp đủ từ', () => {
    const items = [...Array.from({ length: 25 }, (_, i) => make(`Rèm cuốn mẫu ${i}, giá 3.5 triệu`)), make('Rèm vải'), make('Cuốn sổ tay')]
    for (const q of ['rèm cuốn', '3.5', 'RÈM', 'mẫu 1', 'uố']) {
      const got = recallItems(q, items, today)
      for (const e of old(q, items)) expect(got, q).toContain(e)
      expect(got.slice(0, old(q, items).length).every((e) => old(q, items).includes(e)), q).toBe(true)
    }
    expect(recallItems('rèm cuốn', items, today)).toHaveLength(25)
  })

  it('bỏ dấu vẫn ra, thêm mục đạt độ phủ tới 20 mỗi sổ, mục khớp lẻ một từ thì không', () => {
    const full = make('Rèm cuốn màu be'), part = Array.from({ length: 30 }, (_, i) => make(`Rèm cuốn số ${i}`)), shared = make('Rèm cuốn gỗ', {}, 'shared'), other = make('Rèm vải')
    const paint = Array.from({ length: 60 }, (_, i) => make(`Sơn màu trắng lô ${i}`))
    const got = recallItems('rem cuon mau', [...part, ...paint, full, shared, other], today)
    expect(got[0]).toBe(full)
    expect(got.filter((e) => e.book === 'bot')).toHaveLength(20)
    expect(got).toContain(shared)
    expect(got).not.toContain(other)
  })

  it('không có query thì trả hết; mục hết hạn luôn bỏ', () => {
    const a = make('Một'), gone = make('Hai', { exp: '2026-12-01' })
    expect(recallItems('', [a, gone], today)).toEqual([a])
    expect(recallItems('hai', [a, gone], today)).toEqual([])
  })

  it('query chỉ có ký hiệu thì không trả cả sổ; mục có đúng ký hiệu đó vẫn ra', () => {
    const plain = make('Một'), mark = make('Deadline ??? chưa chốt'), party = make('Sinh nhật Lan 🎉')
    const items = [plain, mark, party]
    expect(recallItems('???', items, today)).toEqual([mark])
    expect(recallItems('🎉', items, today)).toEqual([party])
    expect(recallItems('!!!', items, today)).toEqual([])
    expect(recallItems('  ', items, today)).toEqual(items)
    expect(recallItems('một ???', items, today)).toEqual([plain])
  })

  it('C++ và C# không khớp mọi mục có chữ c', () => {
    const cpp = make('Khoá lập trình C++ cho người mới'), sharp = make('Dự án C# của anh Nam'), room = make('Phòng C tầng hai'), other = make('Chị Chi thích cà phê')
    const items = [cpp, sharp, room, other]
    for (const q of ['C++', 'c++?', '(C++)', 'lap trinh c++']) expect(texts(recallItems(q, items, today)), q).toEqual([cpp.item.text])
    expect(texts(recallItems('C#', items, today))).toEqual([sharp.item.text])
  })
})
