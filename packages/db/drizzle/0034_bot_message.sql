CREATE TABLE "bot_message" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"chain_id" text NOT NULL,
	"hop" integer NOT NULL,
	"kind" text NOT NULL,
	"from_bot_id" text NOT NULL,
	"to_bot_id" text NOT NULL,
	"from_run_id" text,
	"to_run_id" text,
	"text" text NOT NULL,
	"result_status" text,
	"result" text,
	"finished_at" timestamp with time zone,
	"delivered_run_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "approval_floor" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "quiet" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_message" ADD CONSTRAINT "bot_message_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_message" ADD CONSTRAINT "bot_message_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_message" ADD CONSTRAINT "bot_message_from_bot_id_bot_id_fk" FOREIGN KEY ("from_bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_message" ADD CONSTRAINT "bot_message_to_bot_id_bot_id_fk" FOREIGN KEY ("to_bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_message_chain_idx" ON "bot_message" USING btree ("chain_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_message_to_run_idx" ON "bot_message" USING btree ("to_run_id");--> statement-breakpoint
CREATE INDEX "bot_message_from_run_idx" ON "bot_message" USING btree ("from_run_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON bot_message TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_message ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_message_tenant ON bot_message USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
