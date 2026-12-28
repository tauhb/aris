import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC4 Kênh Email, bản vẽ docs/design/nc4-email. Máy chủ thư giả (IMAP/SMTP thường trên 127.0.0.1) và kịch bản model ở global-setup.ts;
// test điều khiển thư qua HTTP (ARIS_E2E_MAIL_CTL). Ảnh chụp vào e2e/shots/nc4-email (không ghi đè docs/design/nc4-email/anh).
const CTL = () => process.env.ARIS_E2E_MAIL_CTL!
const get = async <T>(path: string): Promise<T> => (await fetch(`${CTL()}${path}`)).json() as Promise<T>
const deliver = async (folder: 'INBOX' | 'Sent', raw: string) => { await fetch(`${CTL()}/deliver?folder=${folder}`, { method: 'POST', body: raw }) }
const sentMails = () => get<Array<{ from: string; to: string[]; raw: string }>>('/sent')
const guestRequests = () => get<string[]>('/guest-requests')
const setSmtpPass = (p: string) => get(`/smtp-pass?p=${encodeURIComponent(p)}`)
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const SHOTS = 'shots/nc4-email'

async function shots(p: Page, name: string, before?: () => Promise<void>) {
  const back = p.viewportSize() ?? { width: 1440, height: 900 }
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(300)
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme); await p.waitForTimeout(200)
      await before?.()
      await p.screenshot({ path: `${SHOTS}/${name}-${w}-${theme === 'light' ? 'sang' : 'toi'}.png` })
    }
  }
  await p.setViewportSize(back); await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
}

const BOX = 'hotro@anphat.vn'
/** Thư thô RFC 5322 (CRLF); `html` đặt thì thư có hai phần, `file` đặt thì có tệp đính kèm. */
function raw(o: { from: string; to?: string; cc?: string; subject: string; id: string; body: string; inReplyTo?: string; refs?: string; extra?: string; html?: string; file?: { name: string; mime: string; b64: string } }) {
  const head = `From: ${o.from}\r\nTo: ${o.to ?? BOX}\r\n${o.cc ? `Cc: ${o.cc}\r\n` : ''}Subject: ${o.subject}\r\nMessage-ID: <${o.id}>\r\nDate: Sun, 06 Dec 2026 09:53:00 +0700\r\n`
    + `${o.inReplyTo ? `In-Reply-To: <${o.inReplyTo}>\r\n` : ''}${o.refs ? `References: ${o.refs}\r\n` : ''}${o.extra ?? ''}MIME-Version: 1.0\r\n`
  const text = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${o.body}\r\n`
  if (o.file) {
    return `${head}Content-Type: multipart/mixed; boundary="bb"\r\n\r\n--bb\r\n${text}--bb\r\nContent-Type: ${o.file.mime}; name="${o.file.name}"\r\nContent-Disposition: attachment; filename="${o.file.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${o.file.b64}\r\n--bb--\r\n`
  }
  if (o.html) {
    return `${head}Content-Type: multipart/alternative; boundary="aa"\r\n\r\n--aa\r\n${text}--aa\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${o.html}\r\n--aa--\r\n`
  }
  return `${head}${text}`
}
/** Giải mã từ mã hoá RFC 2047 (=?UTF-8?B?…?= và =?UTF-8?Q?…?=) trong giá trị header. */
const decodeWords = (s: string) => s.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_m, k: string, t: string) =>
  k.toLowerCase() === 'b' ? Buffer.from(t, 'base64').toString('utf8')
    : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'))
const header = (rawMail: string, name: string) => {
  const v = new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t].*)*)`, 'im').exec(rawMail)?.[1]?.replace(/\r?\n[ \t]+/g, ' ').trim()
  return v === undefined ? null : decodeWords(v.replace(/(\?=)\s+(=\?)/g, '$1$2'))
}
/** Thân thư đã giải mã quoted-printable và base64 của từng phần (để kiểm chữ có dấu trong thư gửi đi). */
const bodyText = (rawMail: string) => rawMail.replace(/Content-Transfer-Encoding:[ \t]*(quoted-printable|base64)\r?\n\r?\n([\s\S]*?)(?=\r?\n--[_A-Za-z0-9]|$)/gi, (_m, enc: string, b: string) =>
  enc.toLowerCase() === 'base64' ? Buffer.from(b.replace(/\s+/g, ''), 'base64').toString('utf8')
    : Buffer.from(b.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'))
const PDF_B64 = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64')
const HANH = 'Hạnh <hanh@khach.vn>'
const MARKER = 'DONG-TRICH-DAN-CU-KHONG-DUOC-TOI-MODEL'

test('nối Email, bot trả lời đúng luồng, bỏ thư tự động, nhường khi nhân viên trả lời, CC-only, thư gốc', async ({ page }) => {
  test.setTimeout(420_000)
  await signUp(page, 'Lan', 'lan@anphat-email.vn')
  await onboard(page)

  // 1. Nối kênh qua hộp "Nối Email" (Khác, máy chủ giả). Sai mật khẩu SMTP hiện lỗi đúng khối SMTP.
  await settings(page, 'channels')
  await expect(page.getByRole('heading', { name: 'Kênh' })).toBeVisible()
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await page.getByRole('menuitem', { name: /Email/ }).hover()
  await shots(page, 'e1-menu-noi-kenh')
  await page.getByRole('menuitem', { name: /Email/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Nối Email' })
  await expect(dlg).toBeVisible()
  await shots(page, 'e2-noi-email-google')
  await dlg.getByRole('button', { name: 'Khác', exact: true }).click()
  const info = await get<{ host: string; imapPort: number; smtpPort: number; user: string; pass: string }>('/info')
  await dlg.getByLabel('Địa chỉ email').fill(info.user)
  await dlg.getByLabel('Mật khẩu ứng dụng').fill(info.pass)
  await dlg.getByLabel('Máy chủ IMAP').fill(info.host)
  await dlg.getByLabel('Cổng IMAP').fill(String(info.imapPort))
  await dlg.getByLabel('Máy chủ SMTP').fill(info.host)
  await dlg.getByLabel('Cổng SMTP').fill(String(info.smtpPort))
  await setSmtpPass('mat-khau-smtp-khac')
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  const smtpBlock = dlg.locator('.em-field', { hasText: 'Máy chủ gửi thư (SMTP)' })
  await expect(smtpBlock.getByRole('alert')).toHaveText('SMTP: sai mật khẩu. IMAP đã đăng nhập được.', { timeout: 30_000 })
  await expect(dlg.locator('.em-field', { hasText: 'Máy chủ nhận thư (IMAP)' }).getByRole('alert')).toHaveCount(0)
  await shots(page, 'e3-noi-email-loi-smtp')
  await setSmtpPass('')
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  // Nối xong mở trang chi tiết kênh (E4): không lộ mật khẩu ứng dụng trong trang.
  await expect(page.getByRole('heading', { name: new RegExp(info.user) })).toBeVisible({ timeout: 30_000 })
  expect(await page.content()).not.toContain(info.pass)
  await expect(page.getByText('Đã nối').first()).toBeVisible()

  // Chữ ký và gom tin ngắn lại (mặc định email gom 30 giây) để test chờ được.
  await page.getByRole('button', { name: /^Chữ ký/ }).click()
  await page.getByLabel('Nội dung chữ ký').fill('Hỗ trợ khách hàng An Phát\nĐT 028 1234 5678')
  await page.getByRole('dialog', { name: 'Chữ ký' }).getByRole('button', { name: 'Lưu' }).click()
  await expect(page.getByRole('dialog', { name: 'Chữ ký' })).toBeHidden()
  await page.getByRole('button', { name: /Gom tin trong/ }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: /Gom tin trong/ }).click()
  await page.getByLabel('Số giây').fill('2')
  await page.getByRole('dialog', { name: 'Gom tin trong' }).getByRole('button', { name: 'Lưu' }).click()
  await expect(page.getByRole('dialog', { name: 'Gom tin trong' })).toBeHidden()
  await expect(page.getByRole('button', { name: /Gom tin trong/ })).toContainText('2 giây')
  // Cuộn mọi khung chứa về đầu để ba dòng Hộp thư, Chữ ký, Địa chỉ khác nằm trong ảnh (window.scrollTo không cuộn hộp cài đặt).
  const top = () => page.locator('.em-detail').evaluate((el) => { for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) n.scrollTop = 0 })
  await expect(page.locator('.em-detail')).toBeVisible()
  await shots(page, 'e4-chi-tiet-kenh', top)
  await top()
  await expect(page.locator('.em-detail')).toBeInViewport()
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()

  // 2. Khách gửi thư có tệp: bot trả lời; thư trả lời có Re:, In-Reply-To, References, Auto-Submitted, chữ ký, trích dẫn.
  const M1 = 'khach-1@khach.vn'
  await deliver('INBOX', raw({ from: HANH, subject: 'Hỏi báo giá bàn gỗ', id: M1, body: 'Chào shop, Báo giá bàn gỗ sồi 1m6 giúp mình, hợp đồng mẫu ở file đính kèm.',
    file: { name: 'hop-dong.pdf', mime: 'application/pdf', b64: PDF_B64 } }))
  await expect.poll(async () => (await sentMails()).filter((m) => m.to.includes('hanh@khach.vn')).length, { timeout: 60_000 }).toBe(1)
  const r1 = (await sentMails()).find((m) => m.to.includes('hanh@khach.vn'))!
  expect(r1.from).toBe(info.user)
  expect(header(r1.raw, 'Subject')).toBe('Re: Hỏi báo giá bàn gỗ')
  expect(header(r1.raw, 'In-Reply-To')).toBe(`<${M1}>`)
  expect(header(r1.raw, 'References')).toContain(`<${M1}>`)
  expect(header(r1.raw, 'Auto-Submitted')).toBe('auto-replied')
  expect(header(r1.raw, 'X-Aris-Channel')).toBe('1')
  expect(header(r1.raw, 'Message-ID')).toMatch(/^<ch-[^>]+@aris\.channel>$/)
  const body1 = bodyText(r1.raw)
  expect(body1).toContain('4.500.000')
  expect(body1).toContain('Hỗ trợ khách hàng An Phát')
  expect(body1).toMatch(/\n> Chào shop/)
  const botId1 = header(r1.raw, 'Message-ID')!.slice(1, -1)

  // 3. Khách trả lời tiếp với phần trích dẫn dài: model chỉ thấy phần mới.
  const quoted = Array.from({ length: 40 }, (_, i) => `> ${i === 20 ? MARKER : `dòng trích dẫn cũ số ${i}`}`).join('\r\n')
  const M2 = 'khach-2@khach.vn'
  // Thư tự động và thư danh sách thả trước thư thật kế: đều không được tạo hội thoại.
  await deliver('INBOX', raw({ from: 'Hệ thống <may@tudong.vn>', subject: 'Vắng mặt tới thứ Hai', id: 'auto-1@tudong.vn', body: 'Tôi đang nghỉ phép, sẽ trả lời sau.', extra: 'Auto-Submitted: auto-replied\r\n' }))
  await deliver('INBOX', raw({ from: 'Bản tin <tin@bantin.vn>', subject: 'Khuyến mãi tháng 12', id: 'list-1@bantin.vn', body: 'Giảm giá mọi mặt hàng.', extra: 'List-Unsubscribe: <mailto:huy@bantin.vn>\r\nPrecedence: bulk\r\n' }))
  await deliver('INBOX', raw({ from: HANH, subject: 'Re: Hỏi báo giá bàn gỗ', id: M2, inReplyTo: botId1, refs: `<${M1}> <${botId1}>`,
    body: `Cho mình hỏi thêm phí giao hàng nội thành nhé.\r\n\r\nVào CN, 6 thg 12, 2026 lúc 09:54 ${BOX} đã viết:\r\n${quoted}` }))
  await expect.poll(async () => (await sentMails()).filter((m) => m.to.includes('hanh@khach.vn')).length, { timeout: 60_000 }).toBe(2)
  const r2 = (await sentMails()).filter((m) => m.to.includes('hanh@khach.vn'))[1]!
  expect(header(r2.raw, 'In-Reply-To')).toBe(`<${M2}>`)
  expect(header(r2.raw, 'Subject')).toBe('Re: Hỏi báo giá bàn gỗ')
  expect(bodyText(r2.raw)).toContain('50.000')
  const asks = await guestRequests()
  const ask2 = asks.find((t) => t.includes('phí giao hàng nội thành'))!
  expect(ask2).toBeTruthy()
  expect(ask2).not.toContain(MARKER)
  expect(ask2).not.toContain('dòng trích dẫn cũ')

  // 4. Thư tự động và thư danh sách: không có hội thoại, bot không gửi gì cho họ.
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  await expect(page.locator('.ib-list')).toBeVisible()
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  await expect(page.locator('.ib-row', { hasText: 'Hạnh' })).toBeVisible()
  await expect(page.locator('.ib-row', { hasText: /tudong\.vn|bantin\.vn|Hệ thống|Bản tin/ })).toHaveCount(0)
  expect((await sentMails()).some((m) => m.to.some((a) => /tudong\.vn|bantin\.vn/.test(a)))).toBe(false)

  // 5. Nhân viên "gửi từ Gmail" (thư thả vào Đã gửi): tin "gửi từ hộp thư"; khách gửi tiếp thì bot im trong yield_min.
  await page.locator('.ib-row', { hasText: 'Hạnh' }).click()
  await expect(page.locator('.ib-subject', { hasText: 'Hỏi báo giá bàn gỗ' })).toBeVisible()
  await expect(page.getByPlaceholder('Trả lời qua email')).toBeVisible()
  const m1 = page.locator('.msg', { hasText: 'Báo giá bàn gỗ sồi 1m6 giúp mình' })
  await expect(m1.getByText('hop-dong.pdf')).toBeVisible()
  await shots(page, 'e5-hoi-thoai-email')
  await deliver('Sent', raw({ from: `An Phát <${BOX}>`, to: 'hanh@khach.vn', subject: 'Re: Hỏi báo giá bàn gỗ', id: 'gmail-nv-1@anphat.vn', inReplyTo: M2,
    body: 'Chị Hạnh ơi, em Lan bên kho gọi chị báo giờ giao nhé.' }))
  await expect(page.getByText('gửi từ hộp thư')).toBeVisible({ timeout: 90_000 })
  await expect(page.locator('.msg', { hasText: 'em Lan bên kho gọi chị báo giờ giao nhé' })).toBeVisible()
  const nSent = (await sentMails()).length
  const nAsks = (await guestRequests()).length
  await deliver('INBOX', raw({ from: HANH, subject: 'Re: Hỏi báo giá bàn gỗ', id: 'khach-3@khach.vn', inReplyTo: 'gmail-nv-1@anphat.vn', body: 'Nhân tiện bàn gỗ sồi bảo hành mấy năm vậy shop?' }))
  await expect(page.locator('.msg', { hasText: 'bảo hành mấy năm vậy shop' })).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(12_000)
  expect((await sentMails()).length).toBe(nSent)
  expect((await guestRequests()).length).toBe(nAsks)

  // 6. Người trực trả lời trong hộp thư Aris: thư tới khách đúng luồng, không có Auto-Submitted.
  await page.getByPlaceholder('Trả lời qua email').fill('Dạ bàn gỗ sồi bảo hành 24 tháng, em Lan xác nhận ạ.')
  await page.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect.poll(async () => (await sentMails()).filter((m) => m.to.includes('hanh@khach.vn')).length, { timeout: 30_000 }).toBe(3)
  const r3 = (await sentMails()).filter((m) => m.to.includes('hanh@khach.vn'))[2]!
  expect(header(r3.raw, 'Auto-Submitted')).toBeNull()
  expect(header(r3.raw, 'In-Reply-To')).toBe('<khach-3@khach.vn>')
  expect(header(r3.raw, 'Subject')).toBe('Re: Hỏi báo giá bàn gỗ')
  expect(header(r3.raw, 'Message-ID')).toMatch(/^<ch-[^>]+@aris\.channel>$/)
  expect(bodyText(r3.raw)).toContain('bảo hành 24 tháng')

  // 7. Thư chỉ CC (hộp thư chỉ ở dòng CC): Cần người, nhãn "Chỉ được CC".
  await deliver('INBOX', raw({ from: 'Dũng <dung@doitac.vn>', to: 'ketoan@doitac.vn', cc: BOX, subject: 'Chuyển hợp đồng cho bộ phận mua', id: 'cc-1@doitac.vn', body: 'Mọi người xem giúp hợp đồng nhé, hộp hỗ trợ để biết.' }))
  await page.getByRole('tab', { name: /Cần người/ }).click()
  const ccRow = page.locator('.ib-row', { hasText: 'Dũng' })
  await expect(ccRow).toBeVisible({ timeout: 60_000 })
  await expect(ccRow.getByText('Chỉ được CC')).toBeVisible()
  expect((await sentMails()).some((m) => m.to.includes('dung@doitac.vn'))).toBe(false)
  await ccRow.click()
  await expect(page.getByText('Chỉ được CC').first()).toBeVisible()
  // Chờ thẻ Chuyển người tóm tắt xong (không chụp lúc còn "Đang tóm tắt…").
  const card = page.getByRole('region', { name: 'Bot chuyển cho bạn' })
  await expect(card).toBeVisible()
  const summarised = () => expect(page.getByText(/Đang tóm tắt/)).toHaveCount(0, { timeout: 60_000 })
  await summarised()
  await shots(page, 'e7-chi-duoc-cc', summarised)

  // 8. "Xem thư gốc" mở hộp có toàn thân thư (cả phần trích dẫn); rê chuột lên nút.
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  await page.locator('.ib-row', { hasText: 'Hạnh' }).click()
  await expect(page.locator('.ib-subject', { hasText: 'Hỏi báo giá bàn gỗ' })).toBeVisible()
  const orig = page.locator('.ib-msg', { hasText: 'phí giao hàng nội thành nhé' }).getByRole('button', { name: 'Xem thư gốc' })
  await orig.scrollIntoViewIfNeeded()
  await orig.hover()
  await shots(page, 'e5b-xem-thu-goc-hover')
  await orig.click()
  const od = page.getByRole('dialog', { name: 'Thư gốc' })
  await expect(od).toBeVisible()
  await expect(od.getByText(MARKER)).toBeVisible()
  await expect(od.getByText('Cho mình hỏi thêm phí giao hàng nội thành nhé.')).toBeVisible()
  await expect(od.getByText('Bot chỉ đọc phần mới')).toBeVisible()
  await shots(page, 'e6-thu-goc')
  await od.getByRole('button', { name: 'Đóng' }).click()
  await expect(od).toBeHidden()
})
