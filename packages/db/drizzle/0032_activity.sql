CREATE TABLE "bot_revision" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"revision" integer NOT NULL,
	"field" text NOT NULL,
	"before" text NOT NULL,
	"after" text NOT NULL,
	"changed_by" text NOT NULL,
	"run_id" text,
	"undo_of" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot_user_state" ADD COLUMN "notify" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "tool_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "had_tool_error" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_revision" ADD CONSTRAINT "bot_revision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_revision" ADD CONSTRAINT "bot_revision_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_revision" ADD CONSTRAINT "bot_revision_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_revision" ADD CONSTRAINT "bot_revision_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_revision_bot_rev_uidx" ON "bot_revision" USING btree ("bot_id","revision");--> statement-breakpoint
CREATE INDEX "message_run_idx" ON "message" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "run_bot_created_idx" ON "run" USING btree ("bot_id","created_at","id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON bot_revision TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_revision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_revision_tenant ON bot_revision USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
