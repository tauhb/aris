import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { passkey } from '@better-auth/passkey'
import { emailOTP, organization } from 'better-auth/plugins'
import { eq } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import type { Env } from './env.ts'
import type { Mailer } from '@aris/mail'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { signupEntry, type SignupEntry } from './signup.ts'

/** Đăng nhập bằng mật khẩu hoặc passkey: tính là xác nhận lại danh tính (OTP email và đăng ký thì không). */
const REAUTH_PATHS = new Set(['/sign-in/email', '/passkey/verify-authentication', '/passkey/authenticate'])
/** Xem giá trị bí mật cần xác nhận lại trong khoảng này. */
export const REAUTH_WINDOW_MS = 5 * 60_000

export function createAuth(deps: { systemDb: Db; env: Env; mailer: Mailer; onUserCreated?: (u: { id: string; name: string; email: string }, entry?: SignupEntry) => Promise<void> }) {
  return betterAuth({
    secret: deps.env.authSecret,
    baseURL: deps.env.baseUrl,
    trustedOrigins: [deps.env.baseUrl],
    database: drizzleAdapter(deps.systemDb, { provider: 'pg', schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // Đường của plugin organization (mời, gỡ, rời, đổi vai trò, xoá công ty…) đóng hẳn: đi qua đó là lách phần dọn khi gỡ người,
    // nhật ký và luật vai trò. aris làm các việc này bằng RPC của mình. Kiểm theo đường đã khớp nên không lách được bằng cách viết URL.
    hooks: { before: createAuthMiddleware(async (ctx) => { if (ctx.path?.startsWith('/organization/')) throw new APIError('NOT_FOUND', { message: 'Không có đường này.' }) }) },
    plugins: [
      organization({ allowUserToCreateOrganization: false }),
      emailOTP({
        otpLength: 6, expiresIn: 600,
        // Chế độ mời: mã qua email chỉ để đăng nhập, không gửi thư cho người chưa có tài khoản.
        disableSignUp: deps.env.signupMode === 'invite',
        async sendVerificationOTP({ email, otp }) {
          await deps.mailer.send({ to: email, subject: 'Mã đăng nhập aris', text: `Mã đăng nhập aris của bạn là ${otp}. Mã có hiệu lực 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.` })
        },
      }),
      passkey({ rpID: new URL(deps.env.baseUrl).hostname, rpName: 'aris', origin: deps.env.baseUrl }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Mọi đường tạo tài khoản (mật khẩu, mã OTP, đăng nhập bên thứ ba sau này) đều qua đây.
          before: async (u, ctx) => { if (deps.env.signupMode === 'invite') await signupEntry(deps.systemDb, u.email, ctx?.headers) },
          after: async (u, ctx) => {
            const user = { id: u.id, name: u.name, email: u.email }
            if (deps.env.signupMode !== 'invite') return void (await deps.onUserCreated?.(user))
            // Adapter không gộp người dùng và công ty vào một giao dịch: không vào được thì xoá người vừa tạo.
            try { await deps.onUserCreated?.(user, await signupEntry(deps.systemDb, u.email, ctx?.headers)) } catch (e) {
              // Chỉ tên và mã lỗi: lỗi của Drizzle kèm tham số truy vấn (mã mời).
              if (!(e instanceof APIError)) console.error('[signup] không dựng được công ty:', errorLabel(e))
              await deps.systemDb.delete(schema.user).where(eq(schema.user.id, u.id))
              throw e instanceof APIError ? e : new APIError('INTERNAL_SERVER_ERROR', { message: 'Chưa tạo được tài khoản, thử lại.' })
            }
          },
        },
      },
      session: {
        create: {
          after: async (s, ctx) => {
            if (ctx?.path && REAUTH_PATHS.has(ctx.path)) await deps.systemDb.update(schema.session).set({ reauthAt: new Date() }).where(eq(schema.session.id, s.id))
          },
        },
      },
    },
  })
}
function errorLabel(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { code?: string } }
  return `${err?.name ?? 'Error'} ${err?.cause?.code ?? err?.code ?? ''}`.trim()
}
export type Auth = ReturnType<typeof createAuth>
