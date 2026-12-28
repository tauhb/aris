-- Chỉ hệ thống (Better Auth chạy bằng role owner) đọc ghi.
ALTER TABLE passkey ENABLE ROW LEVEL SECURITY;
