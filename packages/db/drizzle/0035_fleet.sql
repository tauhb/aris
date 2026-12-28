CREATE TABLE "bot_section" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "fleet_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "created_by_bot_id" text;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "section_id" text;--> statement-breakpoint
ALTER TABLE "bot_section" ADD CONSTRAINT "bot_section_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_section" ADD CONSTRAINT "bot_section_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_section_name_uidx" ON "bot_section" USING btree ("space_id",lower("name"));--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_created_by_bot_id_bot_id_fk" FOREIGN KEY ("created_by_bot_id") REFERENCES "public"."bot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_section_id_bot_section_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."bot_section"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_created_by_idx" ON "bot" USING btree ("created_by_bot_id");--> statement-breakpoint
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON bot_section TO aris_app;
--> statement-breakpoint
ALTER TABLE bot_section ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_section_tenant ON bot_section USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
