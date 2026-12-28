ALTER TABLE "bot" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
DROP POLICY bot_tenant ON bot;
--> statement-breakpoint
CREATE POLICY bot_tenant ON bot
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND deleted_at IS NULL)
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
