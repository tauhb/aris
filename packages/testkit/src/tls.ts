import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'

/** Chứng chỉ tự ký cho api.test.vn (kèm localhost, 127.0.0.1). Test truyền `cert` làm CA cho bộ lọc mạng. */
export function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aris-tls-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.test.vn',
      '-addext', 'subjectAltName=DNS:api.test.vn,DNS:localhost,IP:127.0.0.1',
      '-addext', 'subjectKeyIdentifier=hash', '-addext', 'authorityKeyIdentifier=keyid:always',
      '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })
    return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>

export async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** Mở máy chủ https tự ký ở 127.0.0.1; `url` dùng host api.test.vn để khớp chứng chỉ. */
export async function startHttps(handler: (origin: string) => Handler): Promise<{ url: string; port: number; ca: string; close: () => Promise<void> }> {
  const tls = selfSigned()
  let origin = ''
  const h = handler as (o: string) => Handler
  let inner: Handler | undefined
  const server = createServer(tls, (req, res) => {
    void (async () => {
      try { await inner!(req, res, await readBody(req)) } catch (e) { res.writeHead(500); res.end(String(e)) }
    })()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as AddressInfo).port
  origin = `https://api.test.vn:${port}`
  inner = h(origin)
  return { url: origin, port, ca: tls.cert, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}

export const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}
