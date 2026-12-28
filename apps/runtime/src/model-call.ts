import { modelEgressFromEnv, modelFetch } from '@aris/contracts/model-egress'

const egress = modelEgressFromEnv()

/** Lời gọi model trực tiếp từ runtime (approval, vision, teach): cùng luật chặn địa chỉ với gateway. */
export const callModel = ((url: string, init: RequestInit) => modelFetch(url, init as never, egress)) as unknown as typeof fetch

/** Mã HTTP của model mà chuỗi model nên chuyển sang model sau: khoá hỏng, hết hạn mức, hết giờ, model không còn, hoặc phía model lỗi. Các mã khác (400, 422...) là lỗi của yêu cầu, đổi model không sửa được. */
export const isSwitchStatus = (status: number): boolean => [401, 402, 403, 404, 408, 429].includes(status) || status >= 500
