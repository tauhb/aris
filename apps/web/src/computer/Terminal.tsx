import { useEffect, useRef } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useRpc } from '../lib/rpc.ts'
import { wsUrl } from './streamUrl.ts'

/** Terminal của máy bot qua luồng PTY. Chế độ xem chỉ đọc: không gửi phím. */
export function Terminal({ botId, control }: { botId: string; control: boolean }) {
  const rpc = useRpc()
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!el.current) return
    const term = new XTerm({ disableStdin: !control, fontSize: 13, cursorBlink: control, theme: { background: '#080d0c' } })
    const fit = new FitAddon(); term.loadAddon(fit); term.open(el.current); fit.fit()
    let ws: WebSocket | null = null
    let closed = false
    void rpc.computer.session({ botId, kind: 'pty', mode: control ? 'control' : 'view' }).then((s) => {
      if (closed) return
      ws = new WebSocket(wsUrl(s.url, { cols: String(term.cols), rows: String(term.rows) }))
      ws.binaryType = 'arraybuffer'
      ws.onmessage = (e) => term.write(new Uint8Array(e.data as ArrayBuffer))
      ws.onclose = (e) => term.write(`\r\n\x1b[90m[đã đóng: ${e.reason || 'mất kết nối'}]\x1b[0m\r\n`)
    }).catch((e) => term.write(`\x1b[31m${(e as Error).message}\x1b[0m\r\n`))
    const enc = new TextEncoder()
    const sub = term.onData((d) => { if (control && ws?.readyState === 1) ws.send(enc.encode(d)) })
    const ro = new ResizeObserver(() => { fit.fit(); if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'resize', cols: term.cols, rows: term.rows })) })
    ro.observe(el.current)
    return () => { closed = true; sub.dispose(); ro.disconnect(); ws?.close(); term.dispose() }
  }, [botId, control, rpc])
  return <div className="pc-term" ref={el} data-readonly={!control} />
}
