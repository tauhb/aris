GRANT SELECT, INSERT, UPDATE, DELETE ON bot_group TO aris_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON group_member TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_group ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE group_member ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_group_tenant ON bot_group
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY group_member_tenant ON group_member
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
