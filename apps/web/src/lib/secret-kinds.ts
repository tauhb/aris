export type SecretKind = 'text' | 'bearer' | 'header' | 'basic' | 'login' | 'env'

export const KIND_LABEL: Record<SecretKind, string> = {
  login: 'Đăng nhập website', bearer: 'Bearer token', header: 'Header tuỳ chỉnh', basic: 'Basic', env: 'Biến môi trường', text: 'Chỉ điền vào ô',
}
export const KINDS = Object.keys(KIND_LABEL) as SecretKind[]
/** Kiểu cần ít nhất một origin (giống checkSecretInput). */
export const NEEDS_ORIGIN = new Set<SecretKind>(['bearer', 'header', 'basic', 'login'])

/** Nhãn ô giá trị theo kiểu. */
export function valueLabel(kind: SecretKind, o: { headerName?: string | null; envName?: string | null }): string {
  if (kind === 'bearer') return 'Token'
  if (kind === 'header') return o.headerName ? `Giá trị header ${o.headerName}` : 'Giá trị header'
  if (kind === 'env') return o.envName ? `Giá trị ${o.envName}` : 'Giá trị'
  return 'Giá trị'
}
