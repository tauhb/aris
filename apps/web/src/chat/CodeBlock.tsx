import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { Mermaid } from './Mermaid.tsx'
import { copyText, textOf } from './text.ts'

/** Trang công khai: sơ đồ mermaid hiện thành khối code, không dựng SVG. */
export const NoDiagramCtx = createContext(false)

export function CodeBlock({ className, children }: { className?: string; children?: ReactNode }) {
  const lang = /language-([\w-]+)/.exec(className ?? '')?.[1]
  const ref = useRef<HTMLElement>(null)
  const [copied, setCopied] = useState(false)
  const noDiagram = useContext(NoDiagramCtx)
  const raw = textOf(children)
  if (!lang && !raw.includes('\n')) return <code className="inline">{children}</code>
  if (lang === 'mermaid' && !noDiagram) return <Mermaid code={raw.trimEnd()} />
  async function copy() {
    await copyText((ref.current?.textContent ?? raw).replace(/\n$/, ''))
    setCopied(true); setTimeout(() => setCopied(false), 1500)
  }
  return (
    <figure className="code">
      <figcaption><span>{lang ?? 'code'}</span>
        <button type="button" className="code-copy" onClick={() => void copy()}>{copied ? 'Đã chép' : 'Sao chép'}</button>
      </figcaption>
      <pre><code ref={ref} className={className}>{children}</code></pre>
    </figure>
  )
}
