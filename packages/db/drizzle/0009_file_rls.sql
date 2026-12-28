GRANT SELECT, INSERT, UPDATE, DELETE ON file TO aris_app;
--> statement-breakpoint
ALTER TABLE file ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY file_tenant ON file USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
