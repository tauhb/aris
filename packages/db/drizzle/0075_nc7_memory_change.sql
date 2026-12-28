CREATE TABLE "memory_change" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"document_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"pos" integer DEFAULT 0 NOT NULL,
	"revision" integer NOT NULL,
	"source" text NOT NULL,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"item_id" text NOT NULL,
	"body" text NOT NULL,
	"state" text,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "memory_document" ADD COLUMN "swept_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_document" ADD COLUMN "swept_revision" integer;--> statement-breakpoint
ALTER TABLE "memory_change" ADD CONSTRAINT "memory_change_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_change" ADD CONSTRAINT "memory_change_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_change" ADD CONSTRAINT "memory_change_document_id_memory_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."memory_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_change_doc_idx" ON "memory_change" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "memory_change_batch_idx" ON "memory_change" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "memory_change_created_idx" ON "memory_change" USING btree ("created_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_change TO aris_app;
--> statement-breakpoint
ALTER TABLE memory_change ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Như memory_revision: theo sổ đọc được (RLS của memory_document: sổ riêng chỉ người của sổ, sổ chung cả space).
CREATE POLICY memory_change_tenant ON memory_change
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND document_id IN (SELECT id FROM memory_document))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND document_id IN (SELECT id FROM memory_document));
