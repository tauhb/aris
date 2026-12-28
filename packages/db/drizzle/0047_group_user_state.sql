CREATE TABLE "group_user_state" (
	"user_id" text NOT NULL,
	"group_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"last_read_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "group_user_state_user_id_group_id_pk" PRIMARY KEY("user_id","group_id")
);
--> statement-breakpoint
ALTER TABLE "group_user_state" ADD CONSTRAINT "group_user_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_user_state" ADD CONSTRAINT "group_user_state_group_id_bot_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."bot_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_user_state" ADD CONSTRAINT "group_user_state_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON group_user_state TO aris_app;
--> statement-breakpoint
ALTER TABLE group_user_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY group_user_state_own ON group_user_state
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true));
