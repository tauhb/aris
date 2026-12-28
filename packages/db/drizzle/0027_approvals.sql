CREATE TABLE "approval_decision" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"tool" text NOT NULL,
	"summary" text NOT NULL,
	"verdict" text NOT NULL,
	"source" text NOT NULL,
	"reason" text,
	"card_message_id" text,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "approval_rule" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text,
	"effect" text NOT NULL,
	"tool" text NOT NULL,
	"pattern" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "space_approval_policy" (
	"space_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"min_mode" text DEFAULT 'never' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "approval_mode" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "taint_source" text;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_approval_policy" ADD CONSTRAINT "space_approval_policy_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_approval_policy" ADD CONSTRAINT "space_approval_policy_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_decision_call_uidx" ON "approval_decision" USING btree ("run_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "approval_rule_space_idx" ON "approval_rule" USING btree ("space_id","bot_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON space_approval_policy TO aris_app;
--> statement-breakpoint
ALTER TABLE space_approval_policy ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY space_approval_policy_tenant ON space_approval_policy USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_rule TO aris_app;
--> statement-breakpoint
ALTER TABLE approval_rule ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY approval_rule_tenant ON approval_rule USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_decision TO aris_app;
--> statement-breakpoint
ALTER TABLE approval_decision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY approval_decision_tenant ON approval_decision USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
