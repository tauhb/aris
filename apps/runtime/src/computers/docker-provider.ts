import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ramFor } from './budget.ts'
import type { DockerApi } from './docker-api.ts'
import type { ComputerProvider, StartSpec } from './provider.ts'

/** URL container dùng để gọi về hub trên host. Colima không có host.docker.internal trỏ về máy Mac. */
export function containerHubUrl(port: number): string {
  let colima = false
  try { colima = execFileSync('docker', ['info', '--format', '{{.Name}}'], { encoding: 'utf8' }).includes('colima') } catch {}
  return `ws://${colima ? 'host.lima.internal' : 'host.docker.internal'}:${port}`
}

/** Profile seccomp cho máy (sinh bằng scripts/gen-seccomp.mjs). Docker API nhận nội dung JSON. */
const SECCOMP_FILE = resolve(import.meta.dirname, '../../../../infra/computer/seccomp-chromium.json')
let seccomp: string | undefined
const seccompJson = () => (seccomp ??= JSON.stringify(JSON.parse(readFileSync(SECCOMP_FILE, 'utf8'))))

const MB = 1024 * 1024
const cname = (id: string) => `aris-c-${id}`
const vname = (id: string) => `aris-home-${id}`
const nname = (id: string) => `aris-net-${id}`
const PROXY = 'http://egress:3128'
const DEFAULT_EGRESS = 'aris-egress'

export class DockerProvider implements ComputerProvider {
  readonly name = 'docker' as const
  private egress?: { hubAddr: string; ready: Promise<void> }
  /** Tên container egress (test đặt riêng để không đụng nhau). */
  readonly egressName: string
  constructor(private o: { api: DockerApi; image: string; egressImage?: string; egressName?: string; egressNetwork?: string }) { this.egressName = o.egressName ?? DEFAULT_EGRESS }

  /** Máy hay mạng thuộc bản Aris này: nhãn là tên egress; không có nhãn là của bản mặc định (máy tạo trước khi có nhãn). */
  private mine(label: string | undefined) { return (label ?? DEFAULT_EGRESS) === this.egressName }

  /**
   * Đảm bảo container aris-egress chạy (mạng bridge mặc định, hoặc egressNetwork) và chuyển cổng hub tới hubAddr.
   * Mỗi lần gọi đều kiểm lại container, vì tiến trình khác có thể đã thay nó (cùng tên, hub khác);
   * chỉ gộp các lần gọi đang chạy dở.
   */
  ensureEgress(hubAddr: string): Promise<void> {
    if (this.egress?.hubAddr === hubAddr) return this.egress.ready
    const ready = this.startEgress(hubAddr).finally(() => { if (this.egress?.ready === ready) this.egress = undefined })
    this.egress = { hubAddr, ready }
    return ready
  }

  private async startEgress(hubAddr: string) {
    const { api } = this.o
    const image = this.o.egressImage ?? 'aris-egress:dev'
    if (!(await api.imageExists(image))) throw new Error(`chưa có image ${image}; chạy \`pnpm computer:build\``)
    const want = await api.imageId(image)
    const cur = await api.inspect(this.egressName)
    if (cur?.State.Running && cur.Image === want && cur.Config.Labels?.['aris.egress'] === hubAddr) return
    await api.remove(this.egressName)
    const id = await api.createContainer(this.egressName, {
      Image: image, Env: [`ARIS_HUB_ADDR=${hubAddr}`], Labels: { 'aris.egress': hubAddr }, User: '65534:65534',
      HostConfig: {
        Memory: 128 * MB, MemorySwap: 128 * MB, PidsLimit: 512, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'],
        ExtraHosts: ['host.docker.internal:host-gateway'], RestartPolicy: { Name: 'unless-stopped' },
        ...(this.o.egressNetwork ? { NetworkMode: this.o.egressNetwork } : {}),
      },
    })
    await api.start(id)
    // Egress mới: nối lại vào mạng của các máy đang có.
    for (const n of await api.networks(`aris.egress=${this.egressName}`)) await api.connect(n.Name, this.egressName, ['egress'])
  }

  async start(s: StartSpec) {
    if (!(await this.o.api.imageExists(this.o.image))) throw new Error(`chưa có image ${this.o.image}; chạy \`pnpm computer:build\``)
    await this.o.api.remove(cname(s.computerId))   // container cũ (nếu có) mang token cũ: thay mới
    await this.o.api.ensureVolume(vname(s.computerId))
    const hub = new URL(s.hubUrl)
    await this.ensureEgress(hub.host)
    // Mạng riêng không có đường ra ngoài; chỉ máy này và egress.
    await this.o.api.ensureNetwork(nname(s.computerId), { internal: true, labels: { 'aris.computer': s.computerId, 'aris.egress': this.egressName } })
    await this.o.api.connect(nname(s.computerId), this.egressName, ['egress'])
    const mem = ramFor(0) * MB
    const id = await this.o.api.createContainer(cname(s.computerId), {
      Image: this.o.image,
      Env: [
        `ARIS_HUB_URL=${hub.protocol}//egress:7600${hub.pathname === '/' ? '' : hub.pathname}${hub.search}`, `ARIS_MACHINE_ID=${s.computerId}`, `ARIS_MACHINE_TOKEN=${s.token}`,
        `HTTP_PROXY=${PROXY}`, `HTTPS_PROXY=${PROXY}`, `http_proxy=${PROXY}`, `https_proxy=${PROXY}`,
        'NO_PROXY=localhost,127.0.0.1,egress', 'no_proxy=localhost,127.0.0.1,egress',
      ],
      Labels: { 'aris.computer': s.computerId, 'aris.install': this.egressName },
      User: '1000:1000',
      HostConfig: {
        Binds: [`${vname(s.computerId)}:/home/aris`],
        Memory: mem, MemorySwap: mem, PidsLimit: 1024, NanoCpus: 2e9, ShmSize: 512 * 1024 * 1024,
        CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges', `seccomp=${seccompJson()}`],
        NetworkMode: nname(s.computerId),
        RestartPolicy: { Name: 'no' },
      },
    })
    await this.o.api.start(id)
  }

  ping() { return this.o.api.ping() }
  /** RAM Docker thấy được; lỗi thì null để runtime dùng RAM máy mình. */
  async hostMemory(): Promise<number | null> { try { return await this.o.api.memTotal() } catch { return null } }
  async currentImageId() { return (await this.o.api.imageExists(this.o.image)) ? this.o.api.imageId(this.o.image) : null }
  async running() {
    return (await this.o.api.list('aris.computer')).filter((c) => this.mine(c.Labels['aris.install'])).map((c) => ({ computerId: c.Labels['aris.computer']!, imageId: c.ImageID || null }))
  }
  async setMemory(computerId: string, mb: number) { await this.o.api.update(cname(computerId), { Memory: mb * MB, MemorySwap: mb * MB }) }
  async stop(computerId: string) {
    await this.o.api.stop(cname(computerId)); await this.o.api.remove(cname(computerId))
    await this.dropNetwork(computerId, this.egressName)
  }
  private async dropNetwork(computerId: string, egress: string) {
    await this.o.api.disconnect(nname(computerId), egress)
    await this.o.api.removeNetwork(nname(computerId))
  }
  /** Xoá mạng aris-net-* không còn container máy. */
  async prune() {
    const live = new Set((await this.o.api.list('aris.computer')).map((c) => c.Labels['aris.computer']))
    for (const n of await this.o.api.networks('aris.computer')) {
      const id = n.Labels['aris.computer']
      if (n.Name.startsWith('aris-net-') && id && !live.has(id) && this.mine(n.Labels['aris.egress'])) await this.dropNetwork(id, this.egressName)
    }
  }
  async destroy(computerId: string) { await this.stop(computerId); await this.o.api.removeVolume(vname(computerId)) }
}
