CREATE TABLE "skill" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"source" text NOT NULL,
	"teach_session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "skill_bot" (
	"skill_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_bot_skill_id_bot_id_pk" PRIMARY KEY("skill_id","bot_id")
);
--> statement-breakpoint
CREATE TABLE "teach_session" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"computer_id" text NOT NULL,
	"user_id" text NOT NULL,
	"state" text DEFAULT 'recording' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"steps" integer DEFAULT 0 NOT NULL,
	"draft" text,
	"trial_run_id" text,
	"skill_id" text,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_teach_session_id_teach_session_id_fk" FOREIGN KEY ("teach_session_id") REFERENCES "public"."teach_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_bot" ADD CONSTRAINT "skill_bot_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_bot" ADD CONSTRAINT "skill_bot_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_bot" ADD CONSTRAINT "skill_bot_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teach_session" ADD CONSTRAINT "teach_session_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_owner_name_uidx" ON "skill" USING btree ("owner_user_id","name") WHERE "skill"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "skill_space_idx" ON "skill" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "skill_bot_bot_idx" ON "skill_bot" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "teach_session_bot_idx" ON "teach_session" USING btree ("bot_id","started_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON skill TO aris_app;
--> statement-breakpoint
ALTER TABLE skill ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_tenant ON skill USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON skill_bot TO aris_app;
--> statement-breakpoint
ALTER TABLE skill_bot ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_bot_tenant ON skill_bot USING (org_id = current_setting('app.org_id', true) AND bot_id IN (SELECT id FROM bot WHERE space_id IN (SELECT aris_user_space_ids())));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON teach_session TO aris_app;
--> statement-breakpoint
ALTER TABLE teach_session ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY teach_session_tenant ON teach_session USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
