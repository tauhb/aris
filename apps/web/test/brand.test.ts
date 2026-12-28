// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url))

test('dấu trong app là bản của Aris', () => {
  const svg = read('brand/aris-mark.svg').toString()
  expect(svg).toContain('<title>Aris</title>')
})

test('bộ icon app đúng kích thước, manifest theo màu khung Vịnh', () => {
  const manifest = JSON.parse(read('manifest.webmanifest').toString()) as { background_color: string; theme_color: string; icons: { src: string; sizes: string }[] }
  expect([manifest.background_color, manifest.theme_color]).toEqual(['#d9e8e5', '#d9e8e5'])
  for (const [file, size] of [...manifest.icons.map((i) => [i.src.slice(1), Number(i.sizes.split('x')[0])] as const), ['apple-touch-icon.png', 180] as const]) {
    const png = read(file)
    expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([size, size])
  }
})
