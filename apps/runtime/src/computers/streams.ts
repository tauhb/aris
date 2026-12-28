import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import type { Activity } from './activity.ts'
import type { ComputerHub } from './hub.ts'
import type { ComputerManager } from './manager.ts'
import { rfbViewFilter } from './rfb-filter.ts'

/**
 * Endpoint nội bộ `/internal/computer-stream` cho API: nối WS của API với luồng VNC/PTY trên máy.
 * Query: botId, kind (vnc|pty), cols, rows, viewOnly=1 (VNC chỉ xem: bỏ phím và chuột).
 */
export function attachStreamEndpoint(o: { server: Server; secret: string; hub: ComputerHub; manager: ComputerManager; activity?: Activity }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 })
  o.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/internal/hand') return
    if (url.pathname !== '/internal/computer-stream') return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (req.headers['x-aris-internal'] !== o.secret) return ws.close(4401, 'unauthorized')
      const botId = url.searchParams.get('botId') ?? ''
      const kind = url.searchParams.get('kind') === 'vnc' ? 'vnc' : 'pty'
      const viewOnly = url.searchParams.get('viewOnly') === '1'
      const cols = Number(url.searchParams.get('cols') ?? 0) || undefined
      const rows = Number(url.searchParams.get('rows') ?? 0) || undefined
      const pending: Buffer[] = []
      let closed = false
      ws.on('message', (d, bin) => { if (bin) pending.push(d as Buffer) })
      ws.on('close', () => { closed = true })
      void (async () => {
        try {
          const machineId = await o.manager.forBot(botId)
          if (kind === 'vnc') await o.manager.ensureScreen(botId, machineId)
          const st = await o.hub.openStream(machineId, { botId, kind, cols, rows })
          if (closed) return st.close()
          // Có người mở viewer/Terminal: máy và màn của bot không bị dọn.
          const done = o.activity?.hold(machineId, botId, 'stream')
          ws.on('close', () => done?.())
          const filter = kind === 'vnc' && viewOnly ? rfbViewFilter() : null
          const toMachine = (b: Buffer) => { const x = filter ? filter.filter(b) : b; if (x.length) st.write(x) }
          ws.removeAllListeners('message')
          for (const b of pending) toMachine(b)
          ws.on('message', (d, bin) => {
            if (bin) return toMachine(d as Buffer)
            try {
              const m = JSON.parse(String(d))
              if (m.t === 'resize' && kind === 'pty' && !viewOnly) void st.resize(Number(m.cols), Number(m.rows)).catch(() => {})
            } catch { /* bỏ frame lạ */ }
          })
          st.onData((b) => { if (ws.readyState === 1) ws.send(b) })
          st.onEnd(() => ws.close(4410, 'máy mất kết nối hoặc luồng đã đóng'))
          ws.on('close', () => st.close())
        } catch (e) {
          ws.close(4500, String((e as Error).message).slice(0, 120))
        }
      })()
    })
  })
  return { close: () => wss.close() }
}

/** Endpoint nội bộ `/internal/hand`: máy ngoài nối qua `/hand` của API, xử lý như cổng hub. */
export function attachHandEndpoint(o: { server: Server; secret: string; hub: ComputerHub }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 })
  o.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/internal/hand') return
    if (req.headers['x-aris-internal'] !== o.secret) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy() }
    wss.handleUpgrade(req, socket, head, (ws) => o.hub.handle(ws))
  })
  return { close: () => wss.close() }
}
