CREATE TABLE "skill_revision" (
	"skill_id" text NOT NULL,
	"org_id" text NOT NULL,
	"revision" integer NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_bot" text,
	CONSTRAINT "skill_revision_skill_id_revision_pk" PRIMARY KEY("skill_id","revision")
);
--> statement-breakpoint
CREATE TABLE "skill_space" (
	"skill_id" text NOT NULL,
	"space_id" text NOT NULL,
	"org_id" text NOT NULL,
	CONSTRAINT "skill_space_skill_id_space_id_pk" PRIMARY KEY("skill_id","space_id")
);
--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "all_spaces" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_revision" ADD CONSTRAINT "skill_revision_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_revision" ADD CONSTRAINT "skill_revision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_space" ADD CONSTRAINT "skill_space_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_space" ADD CONSTRAINT "skill_space_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_space" ADD CONSTRAINT "skill_space_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_space_space_idx" ON "skill_space" USING btree ("space_id");--> statement-breakpoint
INSERT INTO "skill_space" ("skill_id", "space_id", "org_id") SELECT "id", "space_id", "org_id" FROM "skill" ON CONFLICT DO NOTHING;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON skill_space TO aris_app;
--> statement-breakpoint
ALTER TABLE skill_space ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_space_tenant ON skill_space USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON skill_revision TO aris_app;
--> statement-breakpoint
ALTER TABLE skill_revision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_revision_tenant ON skill_revision USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill));
