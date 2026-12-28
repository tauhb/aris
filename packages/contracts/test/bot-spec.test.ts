import { describe, expect, test } from 'vitest'
import { BotSpecZ, changedLabels, checkPhrases, permissionRows, renderSpecText, widensPermissions, BotTestCaseInputZ, type BotSpec } from '../src/bot-spec.ts'

export const baseSpec = (over: Partial<BotSpec> = {}): BotSpec => BotSpecZ.parse({
  specVersion: 1, name: 'Tín', mascot: 'aris', description: 'Báo giá', instructions: 'Anh là Tín.',
  models: [{ credentialId: 'c1', modelId: 'claude-sonnet-5-5' }], thinking: null, costReport: 'near_limit', kbDocsOnly: false,
  skillsOnlyAssigned: false, skills: [{ skillId: 's1', name: 'soan-bao-gia', description: 'Quy trình', contentHash: 'h1' }],
  connectorsOnlyAssigned: false, connections: [{ connectorId: 'k1', connectionId: 'n1', label: 'Gmail chung' }],
  approvalMode: 'ask', disabledTools: ['shell'], fleetEnabled: false, memoryReview: true,
  computerKind: 'team', computerId: null, offlineMode: 'wait', engine: 'dsh', agent: null, agentComputerId: null, agentModel: null,
  voiceCredentialId: null, voiceId: null, ...over,
})

describe('bot-spec', () => {
  test('mức "Chỉ việc rủi ro" nằm giữa Hỏi và Tự động', () => {
    const at = (approvalMode: BotSpec['approvalMode']) => baseSpec({ approvalMode })
    for (const [from, to] of [['ask', 'risky'], ['risky', 'auto'], ['risky', 'never']] as const) expect(widensPermissions(at(from), at(to))).toEqual(['approvalMode'])
    for (const [from, to] of [['auto', 'risky'], ['never', 'risky'], ['risky', 'ask']] as const) expect(widensPermissions(at(from), at(to))).toEqual([])
    expect(changedLabels(at('ask'), at('risky'))).toEqual(['chế độ duyệt Hỏi → Chỉ việc rủi ro'])
  })

  test('widensPermissions', () => {
    const a = baseSpec()
    expect(widensPermissions(a, a)).toEqual([])
    expect(widensPermissions(a, baseSpec({ approvalMode: 'auto' }))).toEqual(['approvalMode'])
    expect(widensPermissions(baseSpec({ approvalMode: 'never' }), a)).toEqual([])
    expect(widensPermissions(a, baseSpec({ disabledTools: [] }))).toEqual(['disabledTools'])
    expect(widensPermissions(a, baseSpec({ fleetEnabled: true }))).toEqual(['fleetEnabled'])
    expect(widensPermissions(baseSpec({ skillsOnlyAssigned: true }), baseSpec())).toEqual(['skillsOnlyAssigned'])
    expect(widensPermissions(a, baseSpec({ connections: [...a.connections, { connectorId: 'k2', connectionId: 'n2', label: 'Notion' }] }))).toEqual(['connections'])
    expect(widensPermissions(a, baseSpec({ computerKind: 'private' }))).toEqual(['computer'])
    expect(widensPermissions(a, baseSpec({ engine: 'agent', agent: 'claude', agentComputerId: 'm1', agentModel: 'x', models: [] }))).toEqual(['engine'])
    const cli = baseSpec({ engine: 'agent', agent: 'claude', agentComputerId: 'm1', agentModel: 'x', models: [] })
    expect(widensPermissions(cli, baseSpec({ ...cli, agent: 'codex' }))).toEqual(['engine'])
    expect(changedLabels(cli, baseSpec({ ...cli, agent: 'codex' }))).toContain('model')
    expect(changedLabels(cli, baseSpec({ ...cli, agentComputerId: 'm2' }))).toContain('model')
  })
  test('changedLabels: đổi nhãn kết nối (cùng connectionId)', () => {
    const a = baseSpec()
    const b = baseSpec({ connections: [{ connectorId: 'k1', connectionId: 'n1', label: 'Gmail kế toán' }] })
    expect(changedLabels(a, b)).toEqual(['đổi tên kết nối Gmail chung → Gmail kế toán'])
    expect(changedLabels(a, a)).toEqual([])
  })
  test('permissionRows đánh dấu dòng nới', () => {
    const rows = permissionRows(baseSpec(), baseSpec({ approvalMode: 'never' }), { connection: (id) => id, computer: () => 'Team' })
    expect(rows.find((r) => r.key === 'approvalMode')).toMatchObject({ before: 'Hỏi', after: 'Không hỏi', widens: true })
  })
  test('renderSpecText theo kiểu tệp đội', () => {
    const t = renderSpecText(baseSpec(), { modelLabel: (_c, m) => m, bodies: { s1: '1. Hỏi khách.' } })
    expect(t).toContain('name: Tín')
    expect(t).toContain('  - claude-sonnet-5-5')
    expect(t).toContain('### Chỉ dẫn\nAnh là Tín.')
    expect(t).toContain('## Skill: soan-bao-gia\n1. Hỏi khách.')
    expect(t).not.toContain('approvalMode')
  })
  test('changedLabels', () => {
    expect(changedLabels(null, baseSpec())).toEqual([])
    expect(changedLabels(baseSpec(), baseSpec({ instructions: 'x', models: [{ credentialId: 'c1', modelId: 'haiku' }] }))).toEqual(['chỉ dẫn', 'model'])
    expect(changedLabels(baseSpec(), baseSpec({ skills: [] }))).toEqual(['gỡ skill soan-bao-gia'])
    expect(changedLabels(baseSpec(), baseSpec({ approvalMode: 'never' }))).toEqual(['chế độ duyệt Hỏi → Không hỏi'])
  })
  test('câu thử và checkPhrases', () => {
    expect(BotTestCaseInputZ.safeParse({ message: 'chào', mustInclude: [], mustExclude: [], rubric: '' }).success).toBe(false)
    expect(BotTestCaseInputZ.safeParse({ message: 'chào', mustInclude: ['dạ'], mustExclude: [], rubric: '' }).success).toBe(true)
    expect(checkPhrases('Dạ, em  CHÀO anh', { mustInclude: ['chào anh'], mustExclude: ['đồng ý giảm'] })).toEqual([])
    expect(checkPhrases('Em đồng ý giảm 30%', { mustInclude: ['hỏi'], mustExclude: ['đồng ý giảm'] })).toEqual(['Thiếu "hỏi"', 'Có "đồng ý giảm"'])
  })
})
