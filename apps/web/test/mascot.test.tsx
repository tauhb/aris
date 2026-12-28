import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { Mascot } from '../src/components/Mascot.tsx'
import { mascotColor } from '../src/components/Mascot.tsx'

test('Mascot vẽ SVG, gắn class eye cho phần trắng, đặt --bot theo màu linh vật', () => {
  const { container } = render(<Mascot id="tron" size={30} label="Lan" />)
  const span = container.querySelector('.mascot') as HTMLElement
  expect(span.style.getPropertyValue('--bot')).toBe(mascotColor('tron'))
  expect(container.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe('Lan')
  expect(container.querySelectorAll('.eye').length).toBeGreaterThan(0)
})

test('id lạ thì dùng linh vật aris', () => {
  expect(mascotColor('khong-co')).toBe(mascotColor('aris'))
})
