CREATE TABLE "routine" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"name" text NOT NULL,
	"instruction" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"trigger" jsonb NOT NULL,
	"model" text,
	"notify" text DEFAULT 'always' NOT NULL,
	"timezone" text NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"backoff_until" timestamp with time zone,
	"watch_state" text,
	"webhook_key_hash" text,
	"github_secret" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "routine_run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"routine_id" text NOT NULL,
	"run_id" text,
	"scheduled_for" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text NOT NULL,
	"missed_count" integer DEFAULT 0 NOT NULL,
	"note" text,
	"payload" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_profile" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_run" ADD CONSTRAINT "routine_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_run" ADD CONSTRAINT "routine_run_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_run" ADD CONSTRAINT "routine_run_routine_id_routine_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routine"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_run" ADD CONSTRAINT "routine_run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_bot_idx" ON "routine" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "routine_due_idx" ON "routine" USING btree ("next_run_at") WHERE "routine"."enabled" and "routine"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_run_slot_uidx" ON "routine_run" USING btree ("routine_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "routine_run_run_idx" ON "routine_run" USING btree ("run_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON routine TO aris_app;
--> statement-breakpoint
ALTER TABLE routine ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY routine_tenant ON routine USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON routine_run TO aris_app;
--> statement-breakpoint
ALTER TABLE routine_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY routine_run_tenant ON routine_run USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
