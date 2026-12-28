/** `runIds` của lệnh dừng: không có (dừng mọi lượt) hay mảng id lượt. */
export const isRunIds = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
