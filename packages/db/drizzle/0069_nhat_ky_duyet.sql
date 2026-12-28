-- NC3: nhật ký quyết định duyệt đọc theo space, mới nhất trước.
CREATE INDEX "approval_decision_space_time_idx" ON "approval_decision" USING btree ("space_id","created_at" DESC NULLS LAST);
