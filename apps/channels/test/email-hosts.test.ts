import { describe, expect, it } from 'vitest'
import { PROVIDERS, assertPublicHost, zohoHosts } from '../src/email/hosts.ts'

describe('hosts', () => {
  it('không cho host riêng/loopback', async () => {
    await expect(assertPublicHost('127.0.0.1', false)).rejects.toMatchObject({ code: 'APP_REJECTED' })
    await expect(assertPublicHost('localhost', false)).rejects.toMatchObject({ code: 'APP_REJECTED' })
    await expect(assertPublicHost('10.0.0.5', false)).rejects.toThrow()
    await expect(assertPublicHost('169.254.169.254', false)).rejects.toThrow()
    await expect(assertPublicHost('::1', false)).rejects.toThrow()
  })
  it('allowPrivate cho qua', async () => {
    await expect(assertPublicHost('127.0.0.1', true)).resolves.toBeUndefined()
  })
  it('host IP công khai qua', async () => {
    await expect(assertPublicHost('8.8.8.8', false)).resolves.toBeUndefined()
  })
  it('host không phân giải được thì từ chối', async () => {
    await expect(assertPublicHost('khong-ton-tai.invalid', false)).rejects.toMatchObject({ code: 'APP_REJECTED' })
  })
  it('preset', () => {
    expect(PROVIDERS.google.imap).toEqual({ host: 'imap.gmail.com', port: 993, secure: 'tls' })
    expect(PROVIDERS.google.smtp).toEqual({ host: 'smtp.gmail.com', port: 465, secure: 'tls' })
    expect(PROVIDERS.zoho.imap.host).toBe('imap.zoho.com')
    expect(zohoHosts('eu').imap.host).toBe('imap.zoho.eu')
    expect(zohoHosts('in').smtp).toEqual({ host: 'smtp.zoho.in', port: 465, secure: 'tls' })
  })
})
