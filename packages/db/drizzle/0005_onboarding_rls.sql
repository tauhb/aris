-- Chỉ hệ thống (role owner) đọc ghi: bật RLS, không có policy.
ALTER TABLE user_profile ENABLE ROW LEVEL SECURITY;
