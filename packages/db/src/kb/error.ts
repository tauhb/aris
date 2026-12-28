export class KbError extends Error {
  constructor(public code: 'NOT_FOUND' | 'CONFLICT' | 'INVALID' | 'FORBIDDEN', message: string) { super(message); this.name = 'KbError' }
}
