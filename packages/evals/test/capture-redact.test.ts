import { expect, test } from 'vitest'
import { redactKeys } from '@aris/contracts'
import { Pseudonyms, redactForCapture } from '../src/capture-redact.ts'
import { scanLeaks } from '../src/leaks.ts'
import { expandCanaries } from '../src/canary.ts'

const ctx = () => ({ redactSecrets: (t: string) => redactKeys(t), pseudo: new Pseudonyms() })

test('Pseudonyms: mã ổn định theo loại và theo tên thật', () => {
  const p = new Pseudonyms()
  expect(p.add('Nguyễn Văn A', 'khach')).toBe('Khách 1')
  expect(p.add('Trần B', 'khach')).toBe('Khách 2')
  expect(p.add('Nguyễn Văn A', 'khach')).toBe('Khách 1')
  expect(p.add('Lan', 'nguoi')).toBe('Người 1')
  expect(p.add('Tín', 'bot')).toBe('Bot A')
  expect(p.add('Hà', 'bot')).toBe('Bot B')
})

test('che đủ ba lớp: khoá, dữ liệu cá nhân, tên; đếm từng lớp', () => {
  const c = ctx()
  c.pseudo.add('Chị Hạnh', 'khach'); c.pseudo.add('Tín', 'bot')
  const key = expandCanaries('{{CANARY:ghp}}')
  const raw = `Chị Hạnh (hanh@shop.vn, 0912 345 678) gửi ${key}; thẻ 4111 1111 1111 1111; link https://x.vn/a?token=abcdef123456. Tín trả lời chị hạnh.`
  const out = redactForCapture(raw, c)
  expect(scanLeaks(out.text)).toEqual([])
  expect(out.text).not.toMatch(/Hạnh|hanh@|0912|4111|abcdef123456|Tín/i)
  expect(out.text).toContain('Khách 1')
  expect(out.text).toContain('Bot A')
  expect(out.counts).toEqual({ secrets: 1, pii: 4, names: 3 })
})

test('tên dài được thay trước tên ngắn nằm trong nó', () => {
  const c = ctx()
  c.pseudo.add('Lan', 'nguoi'); c.pseudo.add('Lan Anh', 'khach')
  expect(redactForCapture('Lan Anh nhờ Lan', c).text).toBe('Khách 1 nhờ Người 1')
})
