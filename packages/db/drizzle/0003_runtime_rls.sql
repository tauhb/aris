GRANT SELECT, INSERT, UPDATE, DELETE ON model_credential, runner, usage_record TO aris_app;
--> statement-breakpoint
ALTER TABLE model_credential ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_credential_org ON model_credential USING (org_id = current_setting('app.org_id', true));
--> statement-breakpoint
ALTER TABLE usage_record ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY usage_record_tenant ON usage_record USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
-- Bật RLS và không có policy nào: aris_app không thấy dòng nào; chỉ role owner (runtime) dùng được.
ALTER TABLE runner ENABLE ROW LEVEL SECURITY;
