import ReactMarkdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import 'highlight.js/styles/github-dark.css'
import { createContext, type ReactNode, useContext } from 'react'
import type { Components } from 'react-markdown'
import { Icon } from '../components/Icon.tsx'
import { CodeBlock, NoDiagramCtx } from './CodeBlock.tsx'

/** Nhãn runtime thay cho khoá bị che (redactKeys của @aris/contracts): hiện thành chip có ổ khoá, không phải chữ trong ngoặc vuông. */
const MASK = /\[(khoá bị che · \d+ ký tự)\]/g
type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> }
function maskChips(node: MdNode) {
  if (!node.children) return
  node.children = node.children.flatMap((c): MdNode[] => {
    if (c.type !== 'text' || !c.value || !c.value.includes('[khoá bị che · ')) { maskChips(c); return [c] }
    const out: MdNode[] = []
    let last = 0
    for (const m of c.value.matchAll(MASK)) {
      if (m.index > last) out.push({ type: 'text', value: c.value.slice(last, m.index) })
      out.push({ type: 'masked', children: [], data: { hName: 'span', hProperties: { className: ['md-masked'] }, hChildren: [{ type: 'text', value: m[1] }] } })
      last = m.index + m[0].length
    }
    if (last < c.value.length) out.push({ type: 'text', value: c.value.slice(last) })
    return out
  })
}
const remarkMasked = () => maskChips

/** Token số trích (Citations.tsx bọc `[n]` hợp lệ bằng U+E000…U+E001): đổi thành nút span `md-cite`, renderer chữ vẽ chip. Code không có token. */
const CITE_TOKEN = /\uE000(\d+)\uE001/g
function citeChips(node: MdNode) {
  if (!node.children) return
  node.children = node.children.flatMap((c): MdNode[] => {
    if (c.type !== 'text' || !c.value || !c.value.includes('\uE000')) { citeChips(c); return [c] }
    const out: MdNode[] = []
    let last = 0
    for (const m of c.value.matchAll(CITE_TOKEN)) {
      if (m.index > last) out.push({ type: 'text', value: c.value.slice(last, m.index) })
      out.push({ type: 'cite', children: [], data: { hName: 'span', hProperties: { className: ['md-cite'] }, hChildren: [{ type: 'text', value: m[1] }] } })
      last = m.index + m[0].length
    }
    if (last < c.value.length) out.push({ type: 'text', value: c.value.slice(last) })
    return out
  })
}
const remarkCite = () => citeChips

/** Hàm vẽ chip trích dẫn của tin đang vẽ. Qua context để `components` cố định giữa các lần vẽ (chip không bị dựng lại, giữ focus khi bấm). */
const CiteCtx = createContext<((n: number) => ReactNode) | null>(null)
function MdSpan({ className, children }: { className?: string; children?: ReactNode }) {
  const cite = useContext(CiteCtx)
  if (className === 'md-masked') return <span className="md-masked"><Icon name="lock" />{children}</span>
  if (className === 'md-cite' && cite) return <>{cite(Number(children))}</>
  return <span className={className}>{children}</span>
}
const COMPONENTS: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => <CodeBlock className={className}>{children}</CodeBlock>,
  span: MdSpan,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
}
const PLAIN = [remarkGfm, remarkMasked]
const CITED = [remarkGfm, remarkMasked, remarkCite]
const REHYPE: NonNullable<Parameters<typeof ReactMarkdown>[0]['rehypePlugins']> = [[rehypeHighlight, { detect: false, plainText: ['mermaid'] }]]

// react-markdown không render HTML thô (không dùng rehype-raw), nên nội dung model không chèn được thẻ.
// `cite`: chữ có token số trích (xem citeTokens ở shell/Citations.tsx); mỗi token vẽ bằng hàm này, Markdown quanh đó giữ nguyên.
export function Markdown({ text, cite, noDiagram = false }: { text: string; cite?: (n: number) => ReactNode; noDiagram?: boolean }) {
  return (
    <div className="md"><NoDiagramCtx.Provider value={noDiagram}>
      <CiteCtx.Provider value={cite ?? null}>
        <ReactMarkdown remarkPlugins={cite ? CITED : PLAIN} rehypePlugins={REHYPE} components={COMPONENTS}>{text}</ReactMarkdown>
      </CiteCtx.Provider>
    </NoDiagramCtx.Provider></div>
  )
}
