CREATE TABLE "kb_sync" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"config" jsonb NOT NULL,
	"connection_id" text,
	"secret" text,
	"has_secret" boolean GENERATED ALWAYS AS (secret IS NOT NULL) STORED NOT NULL,
	"schedule" jsonb NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"next_run_at" timestamp with time zone,
	"run_requested_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"last_stats" jsonb,
	"fail_streak" integer DEFAULT 0 NOT NULL,
	"notified" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kb_sync_kind_chk" CHECK ("kb_sync"."kind" in ('drive','github','website')),
	CONSTRAINT "kb_sync_conn_chk" CHECK ("kb_sync"."connection_id" is null or "kb_sync"."kind" = 'drive'),
	CONSTRAINT "kb_sync_secret_chk" CHECK ("kb_sync"."secret" is null or "kb_sync"."kind" = 'github')
);
--> statement-breakpoint
CREATE TABLE "kb_sync_run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"sync_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"stats" jsonb NOT NULL,
	"error" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connector" DROP CONSTRAINT "connector_kind_chk";--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "sync_id" text;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "external_version" text;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "external_url" text;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "external_path" text;--> statement-breakpoint
ALTER TABLE "kb_sync" ADD CONSTRAINT "kb_sync_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_sync" ADD CONSTRAINT "kb_sync_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_sync" ADD CONSTRAINT "kb_sync_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_sync_run" ADD CONSTRAINT "kb_sync_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_sync_run" ADD CONSTRAINT "kb_sync_run_sync_id_kb_sync_id_fk" FOREIGN KEY ("sync_id") REFERENCES "public"."kb_sync"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_sync_collection_idx" ON "kb_sync" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "kb_sync_due_idx" ON "kb_sync" USING btree ("next_run_at") WHERE not "kb_sync"."paused";--> statement-breakpoint
CREATE INDEX "kb_sync_run_sync_idx" ON "kb_sync_run" USING btree ("sync_id","started_at");--> statement-breakpoint
ALTER TABLE "kb_source" ADD CONSTRAINT "kb_source_sync_id_kb_sync_id_fk" FOREIGN KEY ("sync_id") REFERENCES "public"."kb_sync"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kb_source_sync_ext_uidx" ON "kb_source" USING btree ("sync_id","external_id") WHERE "kb_source"."sync_id" is not null;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_kind_chk" CHECK ("connector"."kind" in ('google_gmail','google_calendar','google_drive','composio_app','mcp','openapi','graphql'));
--> statement-breakpoint
-- RLS kb_sync: đọc theo quyền xem bộ (aris_kb_visible của 6a); ghi chỉ bộ space (aris_kb_source_writable). Bộ công ty ghi qua systemDb.
ALTER TABLE kb_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_sync_read ON kb_sync FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_sync_write ON kb_sync FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
REVOKE ALL ON kb_sync FROM aris_app;
--> statement-breakpoint
GRANT SELECT (id, org_id, collection_id, space_id, kind, title, config, connection_id, has_secret, schedule, paused, next_run_at, run_requested_at,
  locked_until, last_run_at, last_status, last_error, last_stats, fail_streak, notified, created_by, created_at, updated_at) ON kb_sync TO aris_app;
--> statement-breakpoint
-- INSERT theo bảng: drizzle liệt kê mọi cột (DEFAULT) trong câu INSERT nên cấp theo cột sẽ bị từ chối; secret vẫn không đọc được và không UPDATE được.
GRANT INSERT ON kb_sync TO aris_app;
--> statement-breakpoint
GRANT UPDATE (title, config, connection_id, schedule, paused, next_run_at, run_requested_at, created_by, updated_at) ON kb_sync TO aris_app;
--> statement-breakpoint
GRANT DELETE ON kb_sync TO aris_app;
--> statement-breakpoint
-- Nhật ký: aris_app chỉ đọc.
ALTER TABLE kb_sync_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_sync_run_read ON kb_sync_run FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
REVOKE ALL ON kb_sync_run FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON kb_sync_run TO aris_app;
--> statement-breakpoint
-- Công ty đã có ứng dụng Google (đã có connector Gmail của công ty) thì thêm connector Google Drive.
INSERT INTO connector (id, org_id, kind, label, created_by, created_at)
  SELECT gen_random_uuid()::text, c.org_id, 'google_drive', 'Google Drive', c.created_by, now() FROM connector c
  WHERE c.kind = 'google_gmail' AND c.owner_user_id IS NULL AND c.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM connector d WHERE d.org_id = c.org_id AND d.kind = 'google_drive' AND d.archived_at IS NULL);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_kb_sync_org_count() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM public.kb_sync WHERE org_id = current_setting('app.org_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_kb_sync_org_count() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_kb_sync_org_count() TO aris_app;
