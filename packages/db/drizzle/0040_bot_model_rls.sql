GRANT SELECT, INSERT, UPDATE, DELETE ON bot_model TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_model ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_model_tenant ON bot_model
  USING (org_id = current_setting('app.org_id', true) AND bot_id IN (SELECT id FROM bot WHERE space_id IN (SELECT aris_user_space_ids())))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND bot_id IN (SELECT id FROM bot WHERE space_id IN (SELECT aris_user_space_ids())));
--> statement-breakpoint
-- Chuỗi đầu tiên: model dự phòng của model đầu, chỉ khi hai model cùng phạm vi (công ty sang công ty, riêng sang riêng) và bot được dùng model đó.
-- Dòng cũ không phải lựa chọn của chủ bot nên không được thành riêng sang công ty. Bot đã lưu trữ vẫn chép vì bảng nguồn bị xoá ngay sau đây; usableChain lọc lúc chạy.
INSERT INTO bot_model (bot_id, position, credential_id, model_id, org_id)
SELECT b.id, 1, c.id, substr(f.fallback_model, length(c.id) + 2), b.org_id
FROM bot b
JOIN model_fallback f ON f.org_id = b.org_id AND f.primary_model = b.model_provider || '/' || b.model_id
JOIN model_credential head ON head.org_id = b.org_id AND head.id = b.model_provider
JOIN model_credential c ON c.org_id = b.org_id AND f.fallback_model LIKE c.id || '/%'
WHERE head.space_id IS NOT DISTINCT FROM c.space_id AND (c.space_id IS NULL OR c.space_id = b.space_id);
