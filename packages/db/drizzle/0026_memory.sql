CREATE TABLE "memory_document" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"scope" text NOT NULL,
	"bot_id" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_revision" (
	"document_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"revision" integer NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "memory_revision_document_id_revision_pk" PRIMARY KEY("document_id","revision")
);
--> statement-breakpoint
CREATE TABLE "open_work" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "memory_document" ADD CONSTRAINT "memory_document_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_document" ADD CONSTRAINT "memory_document_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_document" ADD CONSTRAINT "memory_document_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_revision" ADD CONSTRAINT "memory_revision_document_id_memory_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."memory_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_revision" ADD CONSTRAINT "memory_revision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_revision" ADD CONSTRAINT "memory_revision_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_document_bot_uidx" ON "memory_document" USING btree ("space_id","bot_id") WHERE "memory_document"."scope" = 'bot';--> statement-breakpoint
CREATE UNIQUE INDEX "memory_document_shared_uidx" ON "memory_document" USING btree ("space_id") WHERE "memory_document"."scope" = 'shared';--> statement-breakpoint
CREATE INDEX "open_work_bot_idx" ON "open_work" USING btree ("bot_id","state");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_document TO aris_app;
--> statement-breakpoint
ALTER TABLE memory_document ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memory_document_tenant ON memory_document USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_revision TO aris_app;
--> statement-breakpoint
ALTER TABLE memory_revision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memory_revision_tenant ON memory_revision USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON open_work TO aris_app;
--> statement-breakpoint
ALTER TABLE open_work ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY open_work_tenant ON open_work USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
