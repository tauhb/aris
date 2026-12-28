#!/usr/bin/env node
// Sinh cặp khoá VAPID cho web push. Chỉ in ra màn hình: người vận hành tự chép vào cấu hình của máy chủ, không commit.
import { generateKeyPairSync } from 'node:crypto'

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const jwk = privateKey.export({ format: 'jwk' })
const bytes = (s) => Buffer.from(s, 'base64url')
console.log(`ARIS_VAPID_PUBLIC_KEY=${Buffer.concat([Buffer.from([4]), bytes(jwk.x), bytes(jwk.y)]).toString('base64url')}`)
console.log(`ARIS_VAPID_PRIVATE_KEY=${jwk.d}`)
