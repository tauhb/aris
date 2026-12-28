/** Nhãn phụ của một giọng hãng (vùng, giới tính) bằng tiếng Việt; bỏ nhãn không giúp chọn ("standard"). */
const ACCENT: Record<string, string | null> = {
  northern: 'miền Bắc', southern: 'miền Nam', central: 'miền Trung', 'bắc': 'miền Bắc', nam: 'miền Nam', trung: 'miền Trung',
  standard: null, 'vi-standard': null, vietnamese: null,
  american: 'Mỹ', british: 'Anh', australian: 'Úc', irish: 'Ireland', indian: 'Ấn Độ',
}
const GENDER: Record<string, string> = { female: 'Nữ', male: 'Nam', neutral: 'Trung tính' }

export function voiceSub(v: { accent?: string; gender?: string; own?: boolean }, extra: Array<string | null | false | undefined> = []): string {
  const k = v.accent?.trim().toLowerCase()
  const accent = k ? (k in ACCENT ? ACCENT[k] : v.accent) : null
  const gender = v.gender ? GENDER[v.gender.toLowerCase()] ?? v.gender : null
  return [...extra, v.own ? 'Giọng của bạn' : null, accent, gender].filter(Boolean).join(' · ')
}
