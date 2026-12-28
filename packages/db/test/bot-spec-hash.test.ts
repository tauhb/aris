import { describe, expect, test } from 'vitest'
import { BotSpecZ, type BotSpec } from '@aris/contracts'
import { canonicalJson, skillContentHash, specHash } from '../src/bot-versions.ts'

const baseSpec = (over: Partial<BotSpec> = {}): BotSpec => BotSpecZ.parse({
  specVersion: 1, name: 'Tín', mascot: 'aris', description: 'Báo giá', instructions: 'Anh là Tín.',
  models: [{ credentialId: 'c1', modelId: 'claude-sonnet-5-5' }], thinking: null, costReport: 'near_limit', kbDocsOnly: false,
  skillsOnlyAssigned: false, skills: [{ skillId: 's1', name: 'soan-bao-gia', description: 'Quy trình', contentHash: 'h1' }],
  connectorsOnlyAssigned: false, connections: [{ connectorId: 'k1', connectionId: 'n1', label: 'Gmail chung' }],
  approvalMode: 'ask', disabledTools: ['shell'], fleetEnabled: false, memoryReview: true,
  computerKind: 'team', computerId: null, offlineMode: 'wait', engine: 'dsh', agent: null, agentComputerId: null, agentModel: null,
  voiceCredentialId: null, voiceId: null, ...over,
})

describe('bot-versions: băm', () => {
  test('canonicalJson xếp khoá, specHash ổn định', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}')
    expect(specHash(baseSpec())).toBe(specHash(BotSpecZ.parse(JSON.parse(JSON.stringify(baseSpec())))))
    expect(specHash(baseSpec({ instructions: 'khác' }))).not.toBe(specHash(baseSpec()))
  })
  test('skillContentHash đổi khi nội dung đổi', () => {
    expect(skillContentHash({ name: 'a', description: 'b', body: 'c' })).not.toBe(skillContentHash({ name: 'a', description: 'b', body: 'd' }))
  })
})
