-- Quyền cho role ứng dụng; role được tạo ở bước triển khai (testkit tạo trong test).
GRANT USAGE ON SCHEMA public TO aris_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aris_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aris_app;
--> statement-breakpoint
-- Tập space của người dùng hiện tại; SECURITY DEFINER để tránh RLS đệ quy trên space_member.
CREATE OR REPLACE FUNCTION aris_user_space_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT sm.space_id FROM space_member sm
  WHERE sm.user_id = current_setting('app.user_id', true)
    AND sm.org_id = current_setting('app.org_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_user_space_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_user_space_ids() TO aris_app;
--> statement-breakpoint
ALTER TABLE space ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY space_tenant ON space USING (org_id = current_setting('app.org_id', true) AND id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE space_member ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY space_member_tenant ON space_member USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE space_key ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY space_key_tenant ON space_key USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_tenant ON bot USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE thread ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY thread_tenant ON thread USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE message ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY message_tenant ON message USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY event_tenant ON event USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY run_tenant ON run USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
