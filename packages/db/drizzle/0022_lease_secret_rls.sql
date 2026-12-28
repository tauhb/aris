GRANT SELECT, INSERT, UPDATE, DELETE ON computer_lease TO aris_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON secret TO aris_app;
--> statement-breakpoint
ALTER TABLE computer_lease ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE secret ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_lease_tenant ON computer_lease USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY secret_tenant ON secret USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
