/** Khoá truy vấn của phiên bản, nháp, bộ câu thử; BotVersions xuất lại cho nơi dùng. */
export const versionsKey = (botId: string) => ['bot-versions', botId]
export const draftKey = (botId: string) => ['bot-draft', botId]
export const testsKey = (botId: string) => ['bot-tests', botId]
/** NC20: khoá truy vấn của tab Đánh giá (thống kê, danh sách); thêm câu thử từ đánh giá thì làm mới cả hai. */
export const ratingsKey = (botId: string) => ['bot-ratings', botId]
