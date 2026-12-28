import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { Icon, ICON_NAMES } from '../src/components/Icon.tsx'

afterEach(cleanup)

test('mọi tên icon vẽ ra một SVG có hình, trang trí nên ẩn với trình đọc màn hình', () => {
  for (const name of ICON_NAMES) {
    const svg = render(<Icon name={name} />).container.querySelector('svg')!
    expect(svg.children.length, name).toBeGreaterThan(0)
    expect(svg.getAttribute('aria-hidden'), name).toBe('true')
    expect(svg.classList.contains('i'), name).toBe(true)
    expect(svg.getAttribute('stroke-width'), name).toBe('1.75')
    cleanup()
  }
})
