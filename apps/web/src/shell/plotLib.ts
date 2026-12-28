// Observable Plot tải lười: chỉ khi thread có thẻ `plot` mới tải (Vite tách thành chunk riêng).
export type PlotLib = typeof import('@observablehq/plot')

let ready: Promise<PlotLib> | undefined
export function loadPlot(): Promise<PlotLib> {
  ready ??= import('@observablehq/plot').catch((e) => { ready = undefined; throw e })
  return ready
}
