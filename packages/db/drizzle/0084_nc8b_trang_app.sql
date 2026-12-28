CREATE TABLE "app_page" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"latest_version_id" text,
	"pinned_version_id" text,
	"public_key" text,
	"password_hash" text,
	"has_password" boolean GENERATED ALWAYS AS (password_hash IS NOT NULL) STORED NOT NULL,
	"expires_at" timestamp with time zone,
	"embed_origins" text[] DEFAULT '{}'::text[] NOT NULL,
	"view_count" bigint DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "app_page_public_key_unique" UNIQUE("public_key")
);
--> statement-breakpoint
CREATE TABLE "app_version" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"page_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"n" integer NOT NULL,
	"html" text NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"run_id" text,
	"user_id" text,
	"restored_from" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_page" ADD CONSTRAINT "app_page_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_page" ADD CONSTRAINT "app_page_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_version" ADD CONSTRAINT "app_version_page_id_app_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."app_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_version" ADD CONSTRAINT "app_version_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_page_bot_slug_uidx" ON "app_page" USING btree ("bot_id","slug");--> statement-breakpoint
CREATE INDEX "app_page_space_idx" ON "app_page" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "app_version_page_n_uidx" ON "app_version" USING btree ("page_id","n");
--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_folder_chk";--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_folder_chk" CHECK ("file"."folder" IS NULL OR "file"."folder" IN ('cho-khach', 'tu-khach', 'trang-app'));
--> statement-breakpoint
ALTER TABLE app_page ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app_version ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- aris_app không đọc password_hash: cấp SELECT theo cột (has_password là cột sinh sẵn).
REVOKE ALL ON app_page, app_version FROM aris_app;
--> statement-breakpoint
GRANT SELECT (id, org_id, space_id, bot_id, slug, title, latest_version_id, pinned_version_id, public_key, has_password, expires_at, embed_origins, view_count, last_viewed_at, created_at, updated_at, archived_at) ON app_page TO aris_app;
--> statement-breakpoint
GRANT SELECT ON app_version TO aris_app;
--> statement-breakpoint
CREATE POLICY app_page_read ON app_page FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY app_version_read ON app_version FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
