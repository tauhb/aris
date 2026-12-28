import { expect, test } from 'vitest'
import type { DockerApi } from '../src/computers/docker-api.ts'
import { DockerProvider } from '../src/computers/docker-provider.ts'

/** Docker giả: chỉ giữ một container egress, đủ cho ensureEgress. */
function fake() {
  let cur: { State: { Running: boolean }; Image: string; Config: { Labels: Record<string, string> } } | null = null
  const created: string[] = []
  const api = {
    imageExists: async () => true,
    imageId: async () => 'img',
    inspect: async () => cur,
    remove: async () => { cur = null },
    createContainer: async (_: string, spec: { Labels: Record<string, string> }) => {
      created.push(spec.Labels['aris.egress']!)
      cur = { State: { Running: true }, Image: 'img', Config: { Labels: spec.Labels } }
      return 'id'
    },
    start: async () => {},
    networks: async () => [],
  }
  return { api: api as unknown as DockerApi, created, replaceBy: (hub: string) => { cur = { State: { Running: true }, Image: 'img', Config: { Labels: { 'aris.egress': hub } } } } }
}

test('tiến trình khác thay egress (hub khác) thì lần gọi sau dựng lại đúng hub', async () => {
  const f = fake()
  const p = new DockerProvider({ api: f.api, image: 'x' })
  await p.ensureEgress('host:3330')
  await p.ensureEgress('host:3330')
  expect(f.created).toEqual(['host:3330'])
  f.replaceBy('host:3322')
  await p.ensureEgress('host:3330')
  expect(f.created).toEqual(['host:3330', 'host:3330'])
})

test('các lần gọi đồng thời chỉ dựng một lần; lỗi thì lần sau thử lại', async () => {
  const f = fake()
  const p = new DockerProvider({ api: f.api, image: 'x' })
  await Promise.all([p.ensureEgress('host:1'), p.ensureEgress('host:1')])
  expect(f.created).toEqual(['host:1'])
  const bad = new DockerProvider({ api: { ...f.api, imageExists: async () => false } as unknown as DockerApi, image: 'x' })
  await expect(bad.ensureEgress('host:1')).rejects.toThrow('chưa có image')
  await expect(bad.ensureEgress('host:1')).rejects.toThrow('chưa có image')
})

/** Docker giả ghi lại spec egress, danh sách máy và mạng. */
function installs(o: { machines?: Array<Record<string, string>>; nets?: Array<{ Name: string; Labels: Record<string, string> }> }) {
  const specs: Array<{ Labels: Record<string, string>; HostConfig: { NetworkMode?: string } }> = [], removed: string[] = []
  const api = {
    imageExists: async () => true, imageId: async () => 'img', inspect: async () => null, remove: async () => {}, start: async () => {},
    createContainer: async (_: string, spec: (typeof specs)[number]) => { specs.push(spec); return 'id' },
    list: async () => (o.machines ?? []).map((Labels) => ({ Labels, ImageID: 'img' })),
    networks: async (label: string) => (label === 'aris.computer' ? (o.nets ?? []) : []),
    disconnect: async () => {}, removeNetwork: async (n: string) => { removed.push(n) },
  }
  return { api: api as unknown as DockerApi, specs, removed }
}

test('egress vào đúng mạng được chỉ định; không đặt thì giữ mạng mặc định', async () => {
  const a = installs({}), b = installs({})
  await new DockerProvider({ api: a.api, image: 'x', egressNetwork: 'aris-hub' }).ensureEgress('runtime:3330')
  await new DockerProvider({ api: b.api, image: 'x' }).ensureEgress('runtime:3330')
  expect(a.specs[0]!.HostConfig.NetworkMode).toBe('aris-hub')
  expect(b.specs[0]!.HostConfig.NetworkMode).toBeUndefined()
})

test('hai bản Aris chung một Docker không thấy và không dọn máy của nhau; máy cũ không nhãn thuộc bản mặc định', async () => {
  const machines: Array<Record<string, string>> = [{ 'aris.computer': 'cu' }, { 'aris.computer': 'mac-dinh', 'aris.install': 'aris-egress' }, { 'aris.computer': 'khac', 'aris.install': 'e2' }]
  const nets = [
    { Name: 'aris-net-mo-coi', Labels: { 'aris.computer': 'mo-coi', 'aris.egress': 'aris-egress' } },
    { Name: 'aris-net-cua-ban-khac', Labels: { 'aris.computer': 'cua-ban-khac', 'aris.egress': 'e2' } },
  ]
  const f = installs({ machines, nets })
  const def = new DockerProvider({ api: f.api, image: 'x' }), other = new DockerProvider({ api: f.api, image: 'x', egressName: 'e2' })
  expect((await def.running()).map((m) => m.computerId)).toEqual(['cu', 'mac-dinh'])
  expect((await other.running()).map((m) => m.computerId)).toEqual(['khac'])
  await def.prune()
  expect(f.removed).toEqual(['aris-net-mo-coi'])
})
