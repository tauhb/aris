import { HandError } from '../../src/computers/hub.ts'

/**
 * Máy giả cho test dùng vi.spyOn(computers, 'call'): write_file/edit_file hỏi máy đường dẫn thật (fs.resolve) và đọc thử tệp đích
 * (fs.read base64, xem file-guard.ts) trước khi ghi. Máy giả coi tệp ghi là tệp mới. Trả undefined khi không phải hai lệnh đó.
 */
export function fileRules(method: string, params: unknown): { path: string } | undefined {
  const p = (params ?? {}) as { path?: string; encoding?: string }
  if (method === 'fs.resolve') return { path: `/máy-giả/${p.path ?? ''}` }
  if (method === 'fs.read' && p.encoding === 'base64') throw new HandError('NOT_FOUND', 'không có tệp')
  return undefined
}
