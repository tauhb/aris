GRANT SELECT, INSERT, UPDATE, DELETE ON message_reaction TO aris_app;
--> statement-breakpoint
ALTER TABLE message_reaction ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY message_reaction_tenant ON message_reaction USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
