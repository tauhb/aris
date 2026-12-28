export const EXIT = { ok: 0, failed: 1, usage: 2, auth: 3, needsInput: 4, timeout: 5, cancelled: 6, team: 7, network: 8 } as const
export class CliError extends Error { constructor(message: string, readonly code: number) { super(message) } }
