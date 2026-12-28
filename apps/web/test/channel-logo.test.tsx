import { afterEach, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { ChannelLogo } from '../src/components/ChannelLogo.tsx'
import { CHANNEL_GLYPH } from '../src/components/channel-logos.ts'

afterEach(cleanup)
const KINDS = ['telegram', 'zalo_personal', 'zalo_bot', 'slack', 'lark', 'messenger', 'instagram', 'zalo_oa'] as const

test('kênh có glyph vẽ <svg> một màu với path, không có chữ', () => {
  for (const kind of ['telegram', 'zalo_personal', 'zalo_bot', 'zalo_oa', 'messenger', 'instagram'] as const) {
    const { container } = render(<ChannelLogo kind={kind} />)
    const svg = container.querySelector('.ch-logo svg')!
    expect(svg, kind).toBeTruthy()
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('fill')).toBe('currentColor')
    expect(svg.querySelector('path')!.getAttribute('d')).toBe(CHANNEL_GLYPH[kind])
    expect((container.firstElementChild as HTMLElement).textContent).toBe('')
    cleanup()
  }
})

test('Slack và Lark không có logo trong Simple Icons: giữ ô chữ S, L, không svg', () => {
  for (const [kind, letter] of [['slack', 'S'], ['lark', 'L']] as const) {
    const { container } = render(<ChannelLogo kind={kind} />)
    expect(container.querySelector('svg')).toBeNull()
    expect(container.querySelector('.ch-logo')!.textContent).toBe(letter)
    cleanup()
  }
})

test('mọi loại kênh đều aria-hidden và giữ kích thước size', () => {
  for (const kind of KINDS) for (const size of [14, 16, 20, 28]) {
    const { container } = render(<ChannelLogo kind={kind} size={size} />)
    const el = container.firstElementChild as HTMLElement
    expect(el.getAttribute('aria-hidden'), kind).toBe('true')
    expect(el.style.width).toBe(`${size}px`)
    expect(el.style.height).toBe(`${size}px`)
    cleanup()
  }
})
