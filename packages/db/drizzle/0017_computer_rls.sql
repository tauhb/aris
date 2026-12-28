GRANT SELECT, INSERT, UPDATE, DELETE ON computer TO aris_app;
--> statement-breakpoint
ALTER TABLE computer ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_tenant ON computer USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
