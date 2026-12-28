// channels-setup.ts
import { eq } from 'drizzle-orm'
import { schema, sealChannelCredential } from '@aris/db'
import { createNoopChannels, rpcClient, startTestApi } from './helpers.ts'

export const TOKEN = '7000000001:AAE-bi-mat-cua-lan-khong-duoc-lo'

/** Quân đăng ký trước nên là chủ công ty (quản trị, không ở space); Lan nối kênh; Minh, Thảo cùng space "Bán hàng". */
export async function setupChannels() {
  const api = await startTestApi()
  const ch = api.deps.channels as ReturnType<typeof createNoopChannels>
  const quan = rpcClient(api, await api.signUp('quan@anphat.vn', 'Quân'))
  const orgId = (await quan.me.get()).org.id
  for (const e of ['lan', 'minh', 'thao']) await quan.members.invite({ email: `${e}@anphat.vn`, role: 'member' })
  const lanCookie = await api.signUp('lan@anphat.vn', 'Lan')
  const lan = rpcClient(api, lanCookie)
  const minhCookie = await api.signUp('minh@anphat.vn', 'Minh')
  const minh = rpcClient(api, minhCookie)
  const thaoCookie = await api.signUp('thao@anphat.vn', 'Thảo')
  const thao = rpcClient(api, thaoCookie)
  const [lanId, minhId, thaoId] = await Promise.all([lan, minh, thao].map(async (c) => (await c.me.get()).user.id))
  const spaceId = (await lan.spaces.create({ name: 'Bán hàng' })).id
  await lan.spaces.addMembers({ spaceId, userIds: [minhId!, thaoId!], role: 'member' })
  const botId = (await lan.bots.create({ spaceId, name: 'Tín', mascot: 'lam' })).id
  const cliBotId = (await lan.bots.create({ spaceId, name: 'Codex', mascot: 'lam' })).id
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, cliBotId))
  const quanId = (await quan.me.get()).user.id
  const seedChannel = async (id: string, kind: 'telegram' | 'zalo_personal' | 'slack' | 'messenger' | 'instagram' | 'zalo_oa' = 'telegram', o: { audience?: 'guest' | 'member' } = {}) => {
    const zalo = kind === 'zalo_personal', slack = kind === 'slack', ms = kind === 'messenger', ig = kind === 'instagram', zo = kind === 'zalo_oa'
    const credential = zalo ? { kind: 'zalo_personal' as const, uid: '9000000001', cookie: [], imei: 'i', userAgent: 'u' }
      : slack ? { kind: 'slack' as const, botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }
      : ms ? { kind: 'messenger' as const, pageId: `p-${id}`, pageToken: 'p' }
      : ig ? { kind: 'instagram' as const, pageId: `p-${id}`, igUserId: `ig-${id}`, pageToken: 'p' }
      : zo ? { kind: 'zalo_oa' as const, oaId: `oa-${id}`, accessToken: 'a', refreshToken: 'r', accessExpiresAt: '2030-01-01T00:00:00Z' }
      : { kind: 'telegram' as const, token: TOKEN, webhookSecret: 'w' }
    const name = zalo || ms || ig ? 'An Phát Shop' : zo ? 'An Phát CSKH' : slack ? 'An Phát Slack' : 'Shop An Phát'
    const externalRef = zalo ? '9000000001' : slack ? `T1:U-${id}` : ms ? `p-${id}` : ig ? `ig-${id}` : zo ? `oa-${id}` : '@shop_anphat_bot'
    await api.deps.systemDb.insert(schema.channel).values({ id, orgId, spaceId, ownerId: lanId!, kind, name, defaultBotId: botId, autoReplyStrangers: !zalo,
      credential: sealChannelCredential(api.deps.env.masterKey, id, credential), audience: o.audience ?? 'guest',
      externalRef, ...(zalo ? { externalLabel: '0912 *** 456' } : {}) })
    return id
  }
  return { api, ch, quan, lanCookie, lan, minh, minhCookie, thao, thaoCookie, orgId, spaceId, botId, cliBotId, quanId, lanId: lanId!, minhId: minhId!, thaoId: thaoId!, seedChannel }
}
