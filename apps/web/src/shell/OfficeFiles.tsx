import type { Message } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { fmtSize, isImage } from '../lib/files.ts'
import { FileItem } from './FileItem.tsx'

export interface FileBlock { fileId: string; name: string; mime: string; size: number }

const OFFICE: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
}
const EXT: Record<string, string> = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' }

/** "Word", "Excel", "PowerPoint" cho tệp Office (theo MIME, không có thì theo đuôi); null nếu không phải. */
export function officeKind(f: { name: string; mime: string }): string | null {
  return OFFICE[f.mime] ?? EXT[f.name.split('.').pop()?.toLowerCase() ?? ''] ?? null
}
const isPdf = (f: FileBlock) => f.mime === 'application/pdf' || /\.pdf$/i.test(f.name)
const filesOf = (m: Message) => m.blocks.filter((b) => b.type === 'file') as unknown as FileBlock[]
const onlyFiles = (m: Message) => m.role === 'bot' && !!m.runId && m.blocks.length > 0 && m.blocks.every((b) => b.type === 'file')

/**
 * Bộ tệp Office của một lượt bot (bản vẽ skills-office S4): mỗi lần attach_file là một tin chỉ có tệp; các tin liền nhau cùng lượt
 * gộp lại khi trong đó có tệp .docx/.xlsx/.pptx, để ảnh trang và PDF gửi kèm hiện cùng chỗ. `start`: id tin đầu → các tệp; `hidden`: tin đã gộp.
 */
export function officeSets(messages: Message[]): { start: Map<string, FileBlock[]>; hidden: Set<string> } {
  const start = new Map<string, FileBlock[]>(), hidden = new Set<string>()
  for (let i = 0; i < messages.length;) {
    const m = messages[i]!
    if (!onlyFiles(m)) { i++; continue }
    let j = i + 1
    while (j < messages.length && onlyFiles(messages[j]!) && messages[j]!.runId === m.runId) j++
    const run = messages.slice(i, j), files = run.flatMap(filesOf)
    if (files.some((f) => officeKind(f))) {
      start.set(m.id, files)
      for (const x of run.slice(1)) hidden.add(x.id)
    }
    i = j
  }
  return { start, hidden }
}

/** Ảnh trang hiện như ảnh, tệp Office là nút tải có tên và cỡ, PDF có nút "Mở PDF" mở tab mới. */
export function OfficeFiles({ files }: { files: FileBlock[] }) {
  const url = (f: FileBlock) => `/api/files/${f.fileId}`
  const images = files.filter((f) => isImage(f.mime))
  const rest = files.filter((f) => !isImage(f.mime))
  return (
    <div className="ofs">
      {images.map((f) => (
        <FileItem key={f.fileId} fileId={f.fileId} name={f.name}>
          <a className="ofs-img" href={url(f)} target="_blank" rel="noopener noreferrer"><img src={url(f)} alt={f.name} /></a>
        </FileItem>
      ))}
      <div className="ofs-files">
        {rest.map((f) => {
          const kind = officeKind(f)
          return (
            <FileItem key={f.fileId} fileId={f.fileId} name={f.name}>
              {isPdf(f) ? (
                <div className="ofs-file">
                  <Icon name="file" />
                  <span className="ofs-text"><span className="ofs-name">{f.name}</span><small>PDF · {fmtSize(f.size)}</small></span>
                  <a className="ofs-open" href={`${url(f)}?view=1`} target="_blank" rel="noopener noreferrer" aria-label={`Mở PDF ${f.name}`}>Mở PDF</a>
                </div>
              ) : (
                <a className="ofs-file" href={url(f)} download={f.name} aria-label={`Tải ${f.name}`}>
                  <Icon name={kind === 'Excel' ? 'sheet' : 'file'} />
                  <span className="ofs-text"><span className="ofs-name">{f.name}</span><small>{kind ? `${kind} · ` : ''}{fmtSize(f.size)}</small></span>
                  <Icon name="download" />
                </a>
              )}
            </FileItem>
          )
        })}
      </div>
    </div>
  )
}
