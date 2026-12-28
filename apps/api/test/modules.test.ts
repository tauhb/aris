import { afterAll, beforeAll, expect, test } from 'vitest'
import { setFeature } from '@aris/db'
import { needModule } from '../src/modules.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => { s = await setupChannels() }, 120_000)
afterAll(async () => { await s.api.close() })

test('needModule: bật thì qua, tắt thì FORBIDDEN FEATURE_OFF kèm module', async () => {
  const ctx = { deps: s.api.deps, orgId: s.orgId }
  await needModule(ctx, 'tables')
  await s.api.deps.systemDb.transaction((tx) => setFeature(tx, { orgId: s.orgId, key: 'tables', enabled: false, userId: s.quanId }))
  await expect(needModule(ctx, 'tables')).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'FEATURE_OFF', data: { module: 'tables' } })
  await s.api.deps.systemDb.transaction((tx) => setFeature(tx, { orgId: s.orgId, key: 'tables', enabled: true, userId: s.quanId }))
})
