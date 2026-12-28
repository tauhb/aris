/** OpenAPI 3.1 tối thiểu từ bảng route (đường dẫn, phương thức, mô tả, bảo mật Bearer). Thân chi tiết đọc ở docs/api.md. */
export function openApiDoc(routes: ReadonlyArray<{ method: string; path: string; level: string | null; summary: string }>, baseUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const r of routes) {
    const p = r.path.replace(/:([a-zA-Z]+)/g, '{$1}')
    paths[p] ??= {}
    paths[p][r.method.toLowerCase()] = {
      summary: r.summary, ...(r.level ? { security: [{ bearer: [] }], 'x-aris-level': r.level } : {}),
      parameters: [...r.path.matchAll(/:([a-zA-Z]+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })),
      responses: { '200': { description: 'OK' }, '401': { description: 'Khoá không hợp lệ' }, '403': { description: 'Mức khoá không đủ' }, '429': { description: 'Gọi quá nhanh' } },
    }
  }
  return { openapi: '3.1.0', info: { title: 'Aris API', version: '1' }, servers: [{ url: baseUrl }], components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, paths }
}
