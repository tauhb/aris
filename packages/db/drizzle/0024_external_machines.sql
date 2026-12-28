CREATE TABLE "computer_device" (
	"computer_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"owner_user_id" text,
	"name" text NOT NULL,
	"os" text NOT NULL,
	"arch" text NOT NULL,
	"hostname" text NOT NULL,
	"paired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paused_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"shared_bot_ids" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "computer_pair_code" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"target" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"computer_id" text
);
--> statement-breakpoint
CREATE TABLE "computer_rule" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"computer_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"kind" text NOT NULL,
	"pattern" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "space_computer_policy" (
	"space_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"allow_device" boolean DEFAULT false NOT NULL,
	"allow_remote" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
DROP INDEX "computer_team_space_uidx";--> statement-breakpoint
DROP INDEX "computer_private_bot_uidx";--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "computer_id" text;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "offline_mode" text DEFAULT 'wait' NOT NULL;--> statement-breakpoint
ALTER TABLE "computer_device" ADD CONSTRAINT "computer_device_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_device" ADD CONSTRAINT "computer_device_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_device" ADD CONSTRAINT "computer_device_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_device" ADD CONSTRAINT "computer_device_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_pair_code" ADD CONSTRAINT "computer_pair_code_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_pair_code" ADD CONSTRAINT "computer_pair_code_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_pair_code" ADD CONSTRAINT "computer_pair_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_pair_code" ADD CONSTRAINT "computer_pair_code_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_rule" ADD CONSTRAINT "computer_rule_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_rule" ADD CONSTRAINT "computer_rule_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_rule" ADD CONSTRAINT "computer_rule_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_rule" ADD CONSTRAINT "computer_rule_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_rule" ADD CONSTRAINT "computer_rule_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_computer_policy" ADD CONSTRAINT "space_computer_policy_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_computer_policy" ADD CONSTRAINT "space_computer_policy_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_pair_code_hash_uidx" ON "computer_pair_code" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_rule_uidx" ON "computer_rule" USING btree ("computer_id","bot_id","kind","pattern");--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_team_space_uidx" ON "computer" USING btree ("space_id") WHERE "computer"."kind" = 'team' and "computer"."target" = 'sandbox';--> statement-breakpoint
CREATE UNIQUE INDEX "computer_private_bot_uidx" ON "computer" USING btree ("bot_id") WHERE "computer"."kind" = 'private' and "computer"."target" = 'sandbox';--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON computer_pair_code TO aris_app;
--> statement-breakpoint
ALTER TABLE computer_pair_code ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_pair_code_tenant ON computer_pair_code USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON computer_device TO aris_app;
--> statement-breakpoint
ALTER TABLE computer_device ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_device_tenant ON computer_device USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON computer_rule TO aris_app;
--> statement-breakpoint
ALTER TABLE computer_rule ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY computer_rule_tenant ON computer_rule USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON space_computer_policy TO aris_app;
--> statement-breakpoint
ALTER TABLE space_computer_policy ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY space_computer_policy_tenant ON space_computer_policy USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
