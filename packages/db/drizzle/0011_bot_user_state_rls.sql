GRANT SELECT, INSERT, UPDATE, DELETE ON bot_user_state TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_user_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_user_state_own ON bot_user_state USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true));
