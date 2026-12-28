GRANT SELECT, INSERT, UPDATE, DELETE ON computer_screen TO aris_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON computer_event TO aris_app;
--> statement-breakpoint
ALTER TABLE computer_screen ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE computer_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_screen_tenant ON computer_screen USING (org_id = current_setting('app.org_id', true) AND computer_id IN (SELECT id FROM computer));
--> statement-breakpoint
CREATE POLICY computer_event_tenant ON computer_event USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
