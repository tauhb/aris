import { execFileSync } from 'node:child_process'
import { request } from 'node:http'

/** Đường unix socket của Docker: DOCKER_HOST, hoặc context đang dùng (Docker Desktop, Colima…). */
export function dockerSocket(): string {
  const env = process.env.DOCKER_HOST
  if (env?.startsWith('unix://')) return env.slice(7)
  try {
    const host = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { encoding: 'utf8' }).trim()
    if (host.startsWith('unix://')) return host.slice(7)
  } catch {}
  return '/var/run/docker.sock'
}

export class DockerApi {
  private version?: Promise<string>
  constructor(private socketPath: string) {}

  /** Hỏi Docker phiên bản API nó dùng, để chạy được với mọi bản Docker (Docker 29 không nhận API < 1.44). */
  private apiVersion() {
    this.version ??= this.raw<{ ApiVersion: string }>('GET', '/version').then((r) => `v${r.data.ApiVersion}`)
    return this.version
  }

  private async req<T>(method: string, path: string, body?: unknown, ok = [200, 201, 204, 304]): Promise<{ status: number; data: T }> {
    return this.raw<T>(method, `/${await this.apiVersion()}${path}`, body, ok)
  }

  private raw<T>(method: string, path: string, body?: unknown, ok = [200, 201, 204, 304]): Promise<{ status: number; data: T }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
      const r = request({ socketPath: this.socketPath, path, method, headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {} }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const data = text ? (() => { try { return JSON.parse(text) } catch { return text } })() : undefined
          if (!ok.includes(res.statusCode ?? 0)) return reject(new Error(`docker ${method} ${path} → ${res.statusCode}: ${typeof data === 'string' ? data : JSON.stringify(data)}`))
          resolve({ status: res.statusCode ?? 0, data: data as T })
        })
      })
      r.on('error', reject)
      if (payload) r.write(payload)
      r.end()
    })
  }

  /** RAM của máy chạy Docker (với Colima/Docker Desktop là RAM của VM), tính bằng byte. */
  async memTotal() { return (await this.req<{ MemTotal: number }>('GET', '/info')).data.MemTotal }
  async ping() { try { await this.req('GET', '/_ping'); return true } catch { return false } }
  async imageExists(ref: string) { return (await this.req('GET', `/images/${encodeURIComponent(ref)}/json`, undefined, [200, 404])).status === 200 }
  async ensureVolume(name: string) { await this.req('POST', '/volumes/create', { Name: name, Labels: { 'aris.volume': name } }) }
  async createContainer(name: string, spec: object) { return (await this.req<{ Id: string }>('POST', `/containers/create?name=${encodeURIComponent(name)}`, spec)).data.Id }
  async start(id: string) { await this.req('POST', `/containers/${id}/start`) }
  async stop(id: string, seconds = 10) { await this.req('POST', `/containers/${id}/stop?t=${seconds}`, undefined, [204, 304, 404]) }
  async update(id: string, spec: { Memory: number; MemorySwap: number; NanoCpus?: number }) { await this.req('POST', `/containers/${id}/update`, spec) }
  async remove(id: string) { await this.req('DELETE', `/containers/${id}?force=true`, undefined, [204, 404]) }
  async removeVolume(name: string) { await this.req('DELETE', `/volumes/${encodeURIComponent(name)}?force=true`, undefined, [204, 404]) }
  /** Container (kể cả đã dừng) có nhãn label. */
  async list(label: string) {
    const f = encodeURIComponent(JSON.stringify({ label: [label] }))
    return (await this.req<Array<{ Id: string; Names: string[]; Labels: Record<string, string>; State: string; ImageID: string }>>('GET', `/containers/json?all=true&filters=${f}`)).data
  }
  async imageId(ref: string) { return (await this.req<{ Id: string }>('GET', `/images/${encodeURIComponent(ref)}/json`)).data.Id }
  async inspect(id: string) {
    const r = await this.req<{ Image: string; State: { Running: boolean }; Config: { Labels: Record<string, string> | null } }>('GET', `/containers/${id}/json`, undefined, [200, 404])
    return r.status === 404 ? null : r.data
  }

  /** Tạo mạng bridge nếu chưa có. */
  async ensureNetwork(name: string, o: { internal?: boolean; labels?: Record<string, string>; options?: Record<string, string> } = {}) {
    if ((await this.req('GET', `/networks/${encodeURIComponent(name)}`, undefined, [200, 404])).status === 200) return
    await this.req('POST', '/networks/create', { Name: name, Driver: 'bridge', Internal: o.internal ?? false, Labels: o.labels ?? {}, Options: o.options ?? {} }, [201, 409])
  }
  async connect(network: string, container: string, aliases: string[] = []) {
    try {
      await this.req('POST', `/networks/${encodeURIComponent(network)}/connect`, { Container: container, EndpointConfig: { Aliases: aliases } })
    } catch (e) { if (!/already exists/i.test((e as Error).message)) throw e }
  }
  async disconnect(network: string, container: string) {
    try {
      await this.req('POST', `/networks/${encodeURIComponent(network)}/disconnect`, { Container: container, Force: true }, [200, 404])
    } catch (e) { if (!/is not connected/i.test((e as Error).message)) throw e }
  }
  async removeNetwork(name: string) { await this.req('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, [204, 404]) }
  /** Mạng có nhãn label. */
  async networks(label: string) {
    const f = encodeURIComponent(JSON.stringify({ label: [label] }))
    return (await this.req<Array<{ Name: string; Labels: Record<string, string> }>>('GET', `/networks?filters=${f}`)).data
  }
}
