import { useEffect, useId, useState } from 'react'

let ready: Promise<typeof import('mermaid').default> | undefined
function load() {
  ready ??= import('mermaid').then((m) => {
    const light = document.documentElement.dataset.theme === 'light'
    // Theo token của aris.css: nền nút một bậc sáng hơn nền, viền xám, chữ Inter; không bóng đổ.
    m.default.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'base',
      themeVariables: {
        fontFamily: 'Inter, system-ui, sans-serif', fontSize: '13px', background: 'transparent',
        primaryColor: light ? '#f4f4f5' : '#24262b', primaryTextColor: light ? '#0b0c0e' : '#ffffff',
        primaryBorderColor: light ? '#d4d4d8' : '#45474d', lineColor: light ? '#71717a' : '#949494',
        secondaryColor: light ? '#fafafa' : '#1d1f23', tertiaryColor: light ? '#ffffff' : '#141518',
      },
    })
    return m.default
  })
  return ready
}

export function Mermaid({ code }: { code: string }) {
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    load().then((m) => m.render(id, code)).then((r) => { if (alive) setSvg(r.svg) }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [id, code])
  if (failed) return <pre className="code-plain">{code}</pre>
  // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG do mermaid sinh ở securityLevel 'strict' (đã làm sạch)
  return <div className="mermaid" role="img" aria-label="Sơ đồ" dangerouslySetInnerHTML={{ __html: svg ?? '' }} />
}
