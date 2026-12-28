/** Giả cỡ cửa sổ cho useMedia: query có min-width / max-width khớp theo bề rộng `w`. jsdom không có matchMedia: resetWidth xoá lại. */
export function setWidth(w: number) {
  window.matchMedia = ((q: string) => {
    const min = /min-width:\s*(\d+)px/.exec(q), max = /max-width:\s*(\d+)px/.exec(q)
    // Query không nói bề rộng (prefers-*) thì không khớp.
    const matches = !!(min || max) && (!min || w >= Number(min[1])) && (!max || w <= Number(max[1]))
    return { matches, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }
  }) as unknown as typeof window.matchMedia
}
export function resetWidth() { delete (window as { matchMedia?: unknown }).matchMedia }
