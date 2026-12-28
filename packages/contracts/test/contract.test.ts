import { expect, test } from 'vitest'
import { Bot, BotPatch, contract, MASCOT_IDS, ModelCredential, ProductEvent, TeachStep } from '../src/index.ts'

test('Bot chấp nhận linh vật hợp lệ, từ chối linh vật lạ', () => {
  const base = { id: 'b', spaceId: 's', name: 'Lan', description: '', instructions: '', modelProvider: null, modelId: null, thinking: null, engine: 'dsh', agent: null, agentComputerId: null, agentModel: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, approvalMode: 'ask' }
  expect(Bot.parse({ ...base, mascot: 'tron' }).mascot).toBe('tron')
  expect(() => Bot.parse({ ...base, mascot: 'khong-co' })).toThrow()
})

test('BotPatch không cho đổi spaceId và giới hạn instructions 20.000 ký tự', () => {
  expect(BotPatch.safeParse({ spaceId: 'x' }).success).toBe(false)
  expect(BotPatch.safeParse({ instructions: 'a'.repeat(20_001) }).success).toBe(false)
  expect(BotPatch.safeParse({ name: 'Lan', instructions: 'Luôn lễ phép' }).success).toBe(true)
  expect(BotPatch.safeParse({ fleetEnabled: true }).success).toBe(true)
  expect(BotPatch.safeParse({ linked: true }).success).toBe(false)
})

test('contract có đủ thủ tục 1A, 1B, 1E, 2F, 3A, 3B, 5E, 5F, 6B và 6D', () => {
  expect(Object.keys(contract).sort()).toEqual(['activity', 'admin', 'apiKeys', 'approvals', 'apps', 'auth', 'botCaps', 'botMessages', 'bots', 'channels', 'computer', 'connections', 'files', 'groups', 'human', 'kb', 'me', 'members', 'memory', 'models', 'notifications', 'onboarding', 'openWork', 'orgConnect', 'orgSearch', 'plugins', 'promotions', 'push', 'routines', 'runs', 'secrets', 'sections', 'side', 'skills', 'sources', 'spaces', 'tables', 'teach', 'teams', 'threads', 'today', 'usage', 'voice', 'waiting', 'workflows'])
  expect(Object.keys(contract.channels).sort()).toEqual(['acceptRoomOwner', 'addStaff', 'allowStranger', 'approveGroup', 'assign', 'block', 'blocked', 'connect', 'connectEmail', 'connectTelegram', 'connectWidget', 'customerFiles', 'declineRoomOwner', 'draftDiscard', 'draftSend', 'get', 'inbox', 'inboxSearch', 'list', 'mailOriginal', 'markAutomated', 'markRead', 'memberGroups', 'memberLinks', 'oauthConnect', 'oauthPages', 'overrideToday', 'providers', 'reconnect', 'reconnectEmail', 'rejectGroup', 'release', 'remove', 'removeStaff', 'retry', 'roomOwnerInvites', 'roomUpdate', 'rotateWidgetKey', 'send', 'setBot', 'setRoom', 'staffCandidates', 'summary', 'takeover', 'thread', 'typing', 'unblock', 'unlinkMember', 'update', 'updateWidget', 'zaloCancel', 'zaloStart', 'zaloStatus'])
  expect(Object.keys(contract.botMessages).sort()).toEqual(['chain', 'team'])
  expect(Object.keys(contract.apps)).toEqual(['list', 'get', 'restore', 'pin', 'setShare', 'rotateKey', 'archive', 'answerPublic', 'runWorkflow', 'workflows'])
  expect(Object.keys(contract.tables)).toEqual(['work', 'list', 'get', 'create', 'update', 'archive', 'restore', 'delete', 'members', 'files', 'columns', 'rows', 'views', 'history', 'csv'])
  expect(Object.keys(contract.workflows)).toEqual(['list', 'get', 'create', 'rename', 'saveDraft', 'savePins', 'publish', 'enable', 'disable', 'archive', 'delete', 'setAlert', 'setCallers', 'setAppOutput', 'rotateKey', 'rotateForm', 'channelTargets', 'connectorOptions', 'connectorOps', 'writesOf', 'childUpdates', 'export', 'importFile', 'templates', 'backups', 'versions', 'runs', 'approvals'])
  expect(Object.keys(contract.workflows.versions)).toEqual(['list', 'get', 'restoreToDraft'])
  expect(Object.keys(contract.workflows.runs)).toEqual(['start', 'test', 'testStep', 'list', 'get', 'children', 'retry', 'cancel', 'skipWait'])
  expect(Object.keys(contract.workflows.approvals)).toEqual(['decide'])
  expect(Object.keys(contract.tables.rows)).toEqual(['query', 'get', 'create', 'update', 'move', 'delete', 'restore'])
  expect(Object.keys(contract.tables.views)).toEqual(['create', 'update', 'delete', 'reorder'])
  expect(Object.keys(contract.tables.csv)).toEqual(['preview', 'import', 'export'])
  expect(Object.keys(contract.teams).sort()).toEqual(['export', 'exportInfo', 'import', 'importPreview'])
  expect(Object.keys(contract.approvals).sort()).toEqual(['answer', 'delegate', 'forward', 'get', 'log', 'rules', 'setMode', 'space'])
  expect(Object.keys(contract.approvals.log)).toEqual(['list'])
  expect(Object.keys(contract.approvals.rules).sort()).toEqual(['add', 'list', 'remove'])
  expect(Object.keys(contract.memory).sort()).toEqual(['changes', 'get', 'overview', 'resolveSuggestion', 'restore', 'reviewSetting', 'revisions', 'setReview', 'suggestions', 'undoBatch', 'undoReview', 'unforget', 'update'])
  expect(Object.keys(contract.openWork).sort()).toEqual(['delete', 'list', 'save', 'update'])
  expect(Object.keys(contract.bots).sort()).toEqual(['archive', 'copyInfo', 'create', 'draft', 'duplicate', 'export', 'import', 'importPreview', 'improve', 'kb', 'list', 'listArchived', 'models', 'pin', 'ratings', 'remove', 'restore', 'restoreRevision', 'revisions', 'setAgentModel', 'setBudget', 'setModels', 'setNotify', 'setSection', 'tests', 'undo', 'update', 'versions'])
  expect(Object.keys(contract.teach).sort()).toEqual(['discard', 'get', 'note', 'save', 'start', 'stop', 'trial'])
  expect(Object.keys(contract.skills).sort()).toEqual(['archive', 'assign', 'builtin', 'create', 'draftFromMessage', 'forBot', 'get', 'githubPreview', 'list', 'orgGet', 'orgList', 'propose', 'unassign', 'undoSave', 'update', 'withdraw'])
  expect(Object.keys(contract.computer).sort()).toEqual(['approve', 'deleteRule', 'devices', 'download', 'events', 'extend', 'files', 'hint', 'needAnswer', 'overview', 'pairStart', 'pause', 'release', 'rename', 'reset', 'restart', 'resume', 'revoke', 'rules', 'session', 'setBotMachine', 'setKind', 'share', 'spacePolicy', 'status', 'take', 'typeSecret'])
  expect(Object.keys(contract.threads).sort()).toEqual(['apiList', 'context', 'editDraft', 'fork', 'history', 'markRead', 'newSession', 'people', 'prewarm', 'rate', 'react', 'runCosts', 'sealed', 'search', 'send', 'shares', 'skipModel', 'stop', 'subscribe'])
  expect(Object.keys(contract.groups).sort()).toEqual(['archive', 'create', 'get', 'history', 'list', 'listArchived', 'markRead', 'rate', 'react', 'restore', 'send', 'skipModel', 'stop', 'subscribe', 'update'])
  expect(Object.keys(contract.connections).sort()).toEqual(['addMcp', 'botList', 'company', 'composioApps', 'connectComposio', 'declineConnect', 'disconnect', 'list', 'probeMcp', 'refreshTools', 'setBotShared', 'setMcpKey'])
  expect(Object.keys(contract.botCaps).sort()).toEqual(['connectionChoices', 'connections', 'setConnections', 'setConnectionsOnly', 'setSkills', 'setSkillsOnly', 'skillChoices', 'skills'])
  expect(Object.keys(contract.orgConnect).sort()).toEqual(['get', 'removeServer', 'set'])
  expect(Object.keys(contract.orgSearch).sort()).toEqual(['get', 'setChain', 'setKey'])
  expect(Object.keys(contract.admin).sort()).toEqual(['audit', 'backup', 'bots', 'budget', 'connections', 'departments', 'features', 'installRequests', 'kb', 'kbEmbedding', 'members', 'memoryReview', 'notifications', 'orgPolicy', 'overview', 'people', 'pluginsApi', 'policies', 'prices', 'proactive', 'ratings', 'skills', 'spaces', 'usage', 'voice'])
  expect(Object.keys(contract.sources).sort()).toEqual(['clearKey', 'get', 'preview', 'reload', 'remove', 'save', 'setKey', 'setOperations'])
  expect(Object.keys(contract.plugins).sort()).toEqual(['check', 'cloneSkill', 'get', 'install', 'list', 'preview', 'uninstall', 'update'])
  expect(Object.keys(contract.promotions).sort()).toEqual(['propose', 'withdraw'])
  expect(Object.keys(contract.admin.pluginsApi).sort()).toEqual(['addSource', 'install', 'list', 'preview', 'remove', 'setScope'])
  expect(Object.keys(contract.admin.spaces)).toEqual(['list'])
  expect(Object.keys(contract.admin.skills).sort()).toEqual(['approve', 'approvePreview', 'archive', 'list', 'promote', 'read', 'reject', 'save', 'setDisabled'])
  expect(MASCOT_IDS).toContain('aris')
})

test('ProductEvent nhận progress và message.created', () => {
  expect(ProductEvent.parse({ type: 'thread.progress', runId: 'r', delta: 'Dạ' }).type).toBe('thread.progress')
  const m = { id: 'm', seq: 1, role: 'bot', blocks: [{ type: 'text', text: 'x' }], runId: 'r', createdAt: new Date() }
  expect(ProductEvent.parse({ type: 'thread.message.created', message: m }).type).toBe('thread.message.created')
})

test('models.connect không trả apiKey', () => {
  expect(Object.keys(ModelCredential.shape)).not.toContain('apiKey')
})
test('TeachStep nhận bước mở trang không có title (aris-hand bỏ trường rỗng)', () => {
  expect(TeachStep.parse({ t: 1, kind: 'navigate', url: 'file:///home/aris/a.html', target: null, secret: false, frameFileId: 'f1' }))
    .toEqual({ kind: 'navigate', url: 'file:///home/aris/a.html', title: '', target: null, secret: false, frameFileId: 'f1' })
})
