import { describe, expect, it } from 'vitest'
import { normalizeServer } from '../src/server-url.ts'

describe('normalizeServer', () => {
  it.each([
    ['https://aris.congtya.vn/', 'https://aris.congtya.vn'],
    ['https://aris.congtya.vn/app/x?y=1', 'https://aris.congtya.vn'],
    ['aris.congtya.vn', 'https://aris.congtya.vn'],
    ['http://localhost:5190', 'http://localhost:5190'],
    ['http://127.0.0.1:5190/', 'http://127.0.0.1:5190'],
  ])('%s -> %s', (i, o) => expect(normalizeServer(i)).toBe(o))
  it.each(['http://aris.congtya.vn', 'ftp://x', '', 'javascript:alert(1)', 'https://', 'https://user:pw@aris.vn'])('%s -> null', (i) => expect(normalizeServer(i)).toBeNull())
})
