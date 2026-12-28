import * as mod from '@novnc/novnc/lib/rfb.js'

/** noVNC 1.4 là CommonJS: tuỳ cách Vite chuyển đổi, lớp RFB nằm ở default hoặc default.default. */
type RFBClass = typeof import('@novnc/novnc/lib/rfb.js').default
const m = mod as unknown as { default?: RFBClass & { default?: RFBClass } }
export const RFB: RFBClass = (m.default?.default ?? m.default ?? (mod as unknown as RFBClass))
export type RFBInstance = InstanceType<RFBClass>
