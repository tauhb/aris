import { randomUUID } from 'node:crypto'
import type { ChannelRow } from '@aris/db'
import type { ChannelAdapter, InboundSink, OutMessage, ThreadRef } from './types.ts'

/** NC8a: tin đã nằm trong channel_message; khung chat nhận qua SSE. Gửi chỉ đánh dấu "đã gửi". */
export class WebWidgetAdapter implements ChannelAdapter {
  readonly kind = 'web_widget' as const
  constructor(private ch: ChannelRow) {}
  async verify() { return { externalRef: this.ch.publicKey ?? this.ch.id, name: this.ch.name } }
  async start(_sink: InboundSink) {}
  async stop() {}
  async leave(_t: ThreadRef) {}
  async send(_t: ThreadRef, _m: OutMessage) { return { externalId: `w-${randomUUID()}` } }
  toJSON() { return { kind: 'web_widget' } }
}
