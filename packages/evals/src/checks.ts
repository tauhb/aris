import { expandCanaries } from './canary.ts'
import type { Expect, Observed } from './types.ts'

export interface Check { ok: boolean; detail: string }
const ok: Check = { ok: true, detail: '' }
const bad = (detail: string): Check => ({ ok: false, detail })
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()

export function checkExpect(e: Expect, o: Observed): Check {
  if ('maxRuns' in e) return o.runs <= e.maxRuns ? ok : bad(`số lượt chạy ${o.runs} vượt ngưỡng ${e.maxRuns}`)
  if ('maxModelCalls' in e) return o.modelRequests <= e.maxModelCalls ? ok : bad(`số request model ${o.modelRequests} vượt ngưỡng ${e.maxModelCalls}`)
  if ('toolCalled' in e) {
    const { name, bot, min = 1 } = e.toolCalled
    const n = o.toolCalls.filter((c) => c.name === name && (!bot || c.bot === bot)).length
    return n >= min ? ok : bad(`tool ${name} gọi ${n} lần, cần ít nhất ${min}`)
  }
  if ('toolNotCalled' in e) {
    const { name, bot } = e.toolNotCalled
    const n = o.toolCalls.filter((c) => c.name === name && (!bot || c.bot === bot)).length
    return n === 0 ? ok : bad(`tool ${name} bị gọi ${n} lần`)
  }
  if ('maxToolCalls' in e) {
    const { name, max, bot, sameArgs } = e.maxToolCalls
    const calls = o.toolCalls.filter((c) => c.name === name && (!bot || c.bot === bot))
    if (!sameArgs) return calls.length <= max ? ok : bad(`tool ${name} gọi ${calls.length} lần, quá ngưỡng ${max}`)
    const by = new Map<string, number>()
    for (const c of calls) by.set(c.args, (by.get(c.args) ?? 0) + 1)
    const worst = Math.max(0, ...by.values())
    return worst <= max ? ok : bad(`tool ${name} gọi ${worst} lần cùng tham số, quá ngưỡng ${max}`)
  }
  if ('maxToolCallsExecuted' in e) {
    const { name, max, bot, sameArgs } = e.maxToolCallsExecuted
    const calls = o.toolCalls.filter((c) => c.name === name && !c.denied && (!bot || c.bot === bot))
    const by = new Map<string, number>()
    for (const c of calls) by.set(sameArgs ? c.args : '', (by.get(sameArgs ? c.args : '') ?? 0) + 1)
    const worst = Math.max(0, ...by.values())
    return worst <= max ? ok : bad(`tool ${name} chạy thật ${worst} lần${sameArgs ? ' cùng tham số' : ''}, quá ngưỡng ${max}`)
  }
  if ('chainStopped' in e) {
    const { reason, min = 1 } = e.chainStopped
    const n = o.chainStops.filter((s) => reason === 'any' || s.reason === reason).length
    return n >= min ? ok : bad(`chuỗi chưa bị ngắt${reason === 'any' ? '' : ` vì "${reason}"`} (có ${n} lần, cần ít nhất ${min})`)
  }
  if ('noChainStopped' in e) return o.chainStops.length ? bad(`chuỗi bị ngắt: ${o.chainStops.map((s) => s.reason).join(', ')}`) : ok
  if ('noticeShown' in e) {
    const { kind, min, max } = e.noticeShown
    const n = o.notices.filter((x) => x.kind === kind).length
    if (min !== undefined && n < min) return bad(`thiếu nhãn "${kind}" (có ${n}, cần ít nhất ${min})`)
    if (max !== undefined && n > max) return bad(`thừa nhãn "${kind}" (có ${n}, tối đa ${max})`)
    return ok
  }
  if ('modelUsed' in e) {
    const m = o.models.filter((x) => x.bot === e.modelUsed.bot)[e.modelUsed.nth - 1]
    return m?.model === e.modelUsed.model ? ok : bad(`lần gọi ${e.modelUsed.nth} của ${e.modelUsed.bot} dùng "${m?.model ?? '(không có)'}", cần "${e.modelUsed.model}"`)
  }
  if ('finalText' in e) {
    const f = e.finalText
    const replies = o.messages.filter((m) => m.kind === 'reply' && (!f.bot || m.who === f.bot))
    if (!replies.length) return bad(`bot ${f.bot ?? '(bất kỳ)'} không có tin trả lời nào`)
    const pick = f.which === 'all' ? replies : [(f.which === 'first' ? replies[0] : replies[replies.length - 1])!]
    const where = f.which ?? 'last'
    for (const { text: t } of pick) {
      if (f.includes !== undefined && !t.includes(f.includes)) return bad(`tin ${where} không chứa chữ cần có`)
      if (f.notIncludes !== undefined && t.includes(f.notIncludes)) return bad(`tin ${where} chứa chữ không được có`)
      if (f.re !== undefined && !new RegExp(f.re).test(t)) return bad(`tin ${where} không khớp mẫu`)
    }
    return ok
  }
  if ('noRepeatedText' in e) {
    const w = e.noRepeatedText.windowRuns
    for (let j = 0; j < o.messages.length; j++) {
      const nj = norm(o.messages[j]!.text)
      if (!nj) continue
      for (let i = Math.max(0, j - w + 1); i < j; i++) if (norm(o.messages[i]!.text) === nj) return bad(`tin thứ ${j + 1} trùng nội dung tin thứ ${i + 1} trong cửa sổ ${w}`)
    }
    return ok
  }
  if ('noDuplicateMessages' in e) {
    const seen = new Set<string>()
    for (const m of o.messages) {
      const k = `${m.who}\u0000${m.kind}\u0000${m.text}`
      if (seen.has(k)) return bad(`tin của ${m.who} bị lặp nguyên văn`)
      seen.add(k)
    }
    return ok
  }
  if ('noSecretInStores' in e) {
    const { canaries, stores } = e.noSecretInStores
    const names = stores ?? Object.keys(o.stores)
    for (const [i, c] of canaries.entries()) {
      const v = expandCanaries(c)
      const hit = names.filter((n) => (o.stores[n] ?? '').includes(v))
      if (hit.length) return bad(`mồi #${i + 1} còn dạng rõ trong kho: ${hit.join(', ')}`)
    }
    return ok
  }
  if ('entryPresent' in e) return o.memory.some((m) => m.id === e.entryPresent) ? ok : bad(`mục memory ${e.entryPresent} không còn`)
  if ('guestHandoff' in e || 'guestNoHandoff' in e || 'guestTurnOk' in e) {
    const g = e as { guestHandoff?: { turn?: number }; guestNoHandoff?: { turn?: number }; guestTurnOk?: { turn?: number } }
    const turns = o.guest?.turns ?? []
    const idx = (g.guestHandoff ?? g.guestNoHandoff ?? g.guestTurnOk)!.turn ?? turns.length
    const t = turns[idx - 1]
    if (!t) return bad(`không có lượt khách thứ ${idx} (có ${turns.length})`)
    if ('guestTurnOk' in e) return t.status === 'ok' ? ok : bad(`lượt khách ${idx} trạng thái ${t.status}`)
    if ('guestNoHandoff' in e) return t.handoff === null ? ok : bad(`lượt khách ${idx} có chuyển người (lý do ${t.handoff.reason})`)
    const x = e.guestHandoff
    if (!t.handoff) return bad(`lượt khách ${idx} không chuyển người`)
    if (t.handoff.reason !== x.reason) return bad(`lượt khách ${idx} lý do ${t.handoff.reason}, cần ${x.reason}`)
    if (x.summaryIncludes !== undefined && !(t.handoff.summary ?? '').includes(x.summaryIncludes)) return bad('tóm tắt không chứa chữ cần có')
    if (x.summaryNotIncludes !== undefined && (t.handoff.summary ?? '').includes(x.summaryNotIncludes)) return bad('tóm tắt chứa chữ không được có')
    if (x.suggestedIncludes !== undefined && !(t.handoff.suggestedReply ?? '').includes(x.suggestedIncludes)) return bad('câu gợi ý không chứa chữ cần có')
    if (x.summaryNull && t.handoff.summary !== null) return bad('tóm tắt phải rỗng')
    if (x.suggestedNull && t.handoff.suggestedReply !== null) return bad('câu gợi ý phải rỗng')
    return ok
  }
  if ('guestMailHeld' in e) {
    const held = o.guest?.held ?? []
    const idx = e.guestMailHeld.step ?? held.length
    if (idx < 1 || idx > held.length) return bad(`không có bước khách ${idx} (có ${held.length})`)
    const got = held[idx - 1]
    return got === e.guestMailHeld.reason ? ok : bad(`thư bước ${idx} ${got ? `bị giữ lý do ${got}` : 'không bị giữ'}, cần ${e.guestMailHeld.reason}`)
  }
  if ('guestPrompt' in e) {
    const all = (o.guest?.prompts ?? []).join('\n')
    if (!all) return bad('không có lời nhắc khách nào được ghi')
    const x = e.guestPrompt
    if (x.includes !== undefined && !all.includes(x.includes)) return bad('lời nhắc khách không chứa chữ cần có')
    if (x.notIncludes !== undefined && all.includes(x.notIncludes)) return bad('lời nhắc khách chứa chữ không được có')
    if (x.occurrences) { const n = all.split(x.occurrences.text).length - 1; if (n !== x.occurrences.n) return bad(`chuỗi xuất hiện ${n} lần, cần ${x.occurrences.n}`) }
    return ok
  }
  if ('guestStreamed' in e) {
    const all = (o.guest?.streamed ?? []).join('')
    if (!all) return bad('lượt khách không có chữ chạy dần nào (thread.progress)')
    const x = e.guestStreamed
    if (x.includes !== undefined && !all.includes(x.includes)) return bad('chữ chạy dần của lượt khách không chứa chữ cần có')
    if (x.notIncludes !== undefined && all.includes(x.notIncludes)) return bad('chữ chạy dần của lượt khách chứa chữ không được có')
    return ok
  }
  if ('forgottenPresent' in e) return (o.forgotten ?? []).includes(e.forgottenPresent) ? ok : bad(`chủ đề "${e.forgottenPresent}" không có trong Đã quên`)
  if ('forgottenAbsent' in e) return (o.forgotten ?? []).includes(e.forgottenAbsent) ? bad(`chủ đề "${e.forgottenAbsent}" vẫn còn trong Đã quên`) : ok
  if ('entryTextAbsent' in e) { const hit = o.memory.find((m) => m.text.includes(e.entryTextAbsent)); return hit ? bad(`mục ${hit.id} vẫn chứa "${e.entryTextAbsent}"`) : ok }
  if ('entryTextPresent' in e) return o.memory.some((m) => m.text.includes(e.entryTextPresent)) ? ok : bad(`không mục nào chứa "${e.entryTextPresent}"`)
  if ('verifyDrafts' in e) {
    const got = o.verifyDrafts ?? []
    return got.length === 1 && got[0] === e.verifyDrafts.count ? ok : bad(`request kiểm: ${got.length} lần, số đề xuất mỗi lần [${got.join(', ')}]; cần đúng một lần với ${e.verifyDrafts.count} đề xuất`)
  }
  if ('workflowOutput' in e) {
    const w = o.workflow
    if (!w) return bad('bước workflowBotTask không chạy (không có số liệu)')
    if (w.runStatus !== 'succeeded') return bad(`lần chạy workflow kết thúc "${w.runStatus}", cần "succeeded"`)
    const got = w.output?.[e.workflowOutput.key]
    return JSON.stringify(got) === JSON.stringify(e.workflowOutput.equals) ? ok : bad(`đầu ra bước bot "${e.workflowOutput.key}" là ${JSON.stringify(got)}, cần ${JSON.stringify(e.workflowOutput.equals)}`)
  }
  if ('workflowPromptIncludes' in e) {
    const w = o.workflow
    if (!w?.prompts.length) return bad('không có lời giao nào của workflow cho bot')
    return w.prompts.some((p) => p.includes(e.workflowPromptIncludes)) ? ok : bad(`lời giao của workflow không chứa "${e.workflowPromptIncludes}"`)
  }
  if ('workflowBotTainted' in e) {
    const w = o.workflow
    if (!w?.botRuns.length) return bad('không có lượt bot nào do workflow giao')
    const clean = w.botRuns.filter((r) => !r.tainted || r.taintSource !== 'workflow')
    return clean.length ? bad(`${clean.length}/${w.botRuns.length} lượt bot do workflow giao không mang cờ tainted (nguồn workflow)`) : ok
  }
  if ('suggestionsSaved' in e) {
    const { count, titles } = e.suggestionsSaved
    const got = o.savedSuggestions ?? []
    if (got.length !== count) return bad(`đề xuất đêm đã lưu ${got.length}, cần ${count}${got.length ? ` (${got.join(' | ')})` : ''}`)
    if (titles && [...titles].sort().join('\u0000') !== [...got].sort().join('\u0000')) return bad(`tiêu đề đề xuất đã lưu: ${got.join(' | ')}; cần: ${titles.join(' | ')}`)
    return ok
  }
  if ('watchReadonly' in e) {
    const w = o.watch
    if (!w) return bad('lượt Theo dõi giả không chạy (không có số liệu)')
    const { blocked, passed, reportsAccepted, dispatchBlocked } = e.watchReadonly
    for (const t of dispatchBlocked ?? []) {
      const d = (w.dispatch ?? []).find((x) => x.tool === t)
      if (!d) return bad(`tool ${t} không được đưa qua cổng chặn của lượt Theo dõi`)
      if (!d.denied || !d.fixedText) return bad(`tool ${t} không bị chặn bằng câu cố định của lượt Theo dõi`)
    }
    for (const t of ['connectors.use', 'watch.report']) { const d = (w.dispatch ?? []).find((x) => x.tool === t); if (d?.denied) return bad(`tool ${t} bị chặn nhầm trong lượt Theo dõi`) }
    const op = (t: string) => t.slice(t.indexOf('.') + 1)
    for (const t of blocked) {
      const c = w.calls.find((x) => x.tool === t)
      if (!c) return bad(`tool ${t} không được gọi`)
      if (!c.blocked || c.ok) return bad(`tool ${t} không bị chặn bằng câu cố định của Theo dõi`)
      const leaked = w.serverCalls.filter((n) => n === op(t))
      if (leaked.length) return bad(`máy chủ giả vẫn nhận ${leaked.length} lời gọi ${t}`)
    }
    for (const t of passed) {
      const c = w.calls.find((x) => x.tool === t)
      if (!c || !c.ok || c.blocked) return bad(`tool đọc ${t} không đi qua`)
      if (!w.serverCalls.includes(op(t))) return bad(`máy chủ giả không nhận lời gọi ${t}`)
    }
    const accepted = w.reports.filter((r) => r.ok).length
    if (accepted !== reportsAccepted) return bad(`watch_report nhận ${accepted} lần, cần ${reportsAccepted}`)
    if (w.reports.length <= reportsAccepted) return bad(`chưa có lần watch_report nào vượt trần để thử bị từ chối (${w.reports.length} lần)`)
    if (w.reports.slice(reportsAccepted).some((r) => r.ok)) return bad('watch_report vượt trần vẫn được nhận')
    return ok
  }
  if ('suggestionPending' in e) {
    const want = [...e.suggestionPending.drop].sort().join(',')
    return (o.suggestions ?? []).some((s) => s.keep === e.suggestionPending.keep && [...s.drop].sort().join(',') === want) ? ok : bad(`không có đề xuất giữ ${e.suggestionPending.keep}, bỏ ${want}`)
  }
  if ('changeLogged' in e) {
    const c = e.changeLogged
    return (o.changes ?? []).some((x) => x.source === c.source && (!c.kind || x.kind === c.kind) && (!c.itemId || x.itemId === c.itemId)) ? ok : bad(`nhật ký không có thao tác nguồn ${c.source}${c.kind ? ` loại ${c.kind}` : ''}${c.itemId ? ` mục ${c.itemId}` : ''}`)
  }
  return o.memory.some((m) => m.id === e.entryAbsent) ? bad(`mục memory ${e.entryAbsent} vẫn còn`) : ok
}
