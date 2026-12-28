import { vi } from 'vitest'
import type { AuthApi } from '../src/lib/auth.ts'

export function fakeAuth(over: Partial<AuthApi> = {}): AuthApi & { calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    signupMode: vi.fn(async () => 'open' as const),
    signIn: vi.fn(async () => {}), signUp: vi.fn(async () => {}), rejoin: vi.fn(async () => {}), signOut: vi.fn(async () => {}), session: vi.fn(async () => null),
    sendOtp: vi.fn(async (email: string) => { calls.push(['sendOtp', email]) }),
    signInOtp: vi.fn(async (email: string, otp: string) => { calls.push(['signInOtp', email, otp]) }),
    signInPasskey: vi.fn(async () => { calls.push(['signInPasskey']) }),
    addPasskey: vi.fn(async (name: string) => { calls.push(['addPasskey', name]) }),
    listPasskeys: vi.fn(async () => []),
    removePasskey: vi.fn(async (id: string) => { calls.push(['removePasskey', id]) }),
    ...over,
  }
}
