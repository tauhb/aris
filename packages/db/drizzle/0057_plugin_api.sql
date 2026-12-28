CREATE TABLE "install_promotion_request" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "install_promotion_status_chk" CHECK ("install_promotion_request"."status" in ('pending','approved','rejected')),
	CONSTRAINT "install_promotion_kind_chk" CHECK ("install_promotion_request"."target_kind" in ('plugin','connector'))
);
--> statement-breakpoint
CREATE TABLE "org_policy" (
	"org_id" text PRIMARY KEY NOT NULL,
	"member_install" boolean DEFAULT true NOT NULL,
	"internal_allow" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_install" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"owner_user_id" text,
	"repo_url" text NOT NULL,
	"ref" text NOT NULL,
	"subdir" text DEFAULT '' NOT NULL,
	"commit_sha" text NOT NULL,
	"name" text NOT NULL,
	"version" text DEFAULT '' NOT NULL,
	"manifest" jsonb NOT NULL,
	"scope" jsonb,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "plugin_install_sha_chk" CHECK ("plugin_install"."commit_sha" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
ALTER TABLE "connector" DROP CONSTRAINT "connector_kind_chk";--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "spec" jsonb;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "spec_source_url" text;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "spec_hash" text;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "spec_fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "install_id" text;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "scope" jsonb;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "install_id" text;--> statement-breakpoint
ALTER TABLE "install_promotion_request" ADD CONSTRAINT "install_promotion_request_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "install_promotion_request" ADD CONSTRAINT "install_promotion_request_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_policy" ADD CONSTRAINT "org_policy_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_install" ADD CONSTRAINT "plugin_install_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_install" ADD CONSTRAINT "plugin_install_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "install_promotion_pending_uidx" ON "install_promotion_request" USING btree ("target_kind","target_id") WHERE "install_promotion_request"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "plugin_install_org_idx" ON "plugin_install" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_install_id_plugin_install_id_fk" FOREIGN KEY ("install_id") REFERENCES "public"."plugin_install"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_install_id_plugin_install_id_fk" FOREIGN KEY ("install_id") REFERENCES "public"."plugin_install"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_install_idx" ON "connector" USING btree ("install_id");--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_kind_chk" CHECK ("connector"."kind" in ('google_gmail','google_calendar','composio_app','mcp','openapi','graphql'));
--> statement-breakpoint
-- ===== RLS (viết tay). aris_app được cấp mặc định trên bảng mới (0001); thu hẹp theo từng bảng. =====
-- Phạm vi đồ công ty khớp người của phiên: null hay all là toàn công ty; còn lại theo phòng ban và space được tích.
CREATE OR REPLACE FUNCTION aris_scope_visible(p_scope jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_scope IS NULL OR coalesce((p_scope->>'all')::boolean, false)
    OR EXISTS (SELECT 1 FROM member_department md WHERE md.user_id = current_setting('app.user_id', true)
               AND md.org_id = current_setting('app.org_id', true)
               AND md.department_id IN (SELECT jsonb_array_elements_text(coalesce(p_scope->'departmentIds', '[]'::jsonb))))
    OR EXISTS (SELECT 1 FROM space_member sm WHERE sm.user_id = current_setting('app.user_id', true)
               AND sm.org_id = current_setting('app.org_id', true)
               AND sm.space_id IN (SELECT jsonb_array_elements_text(coalesce(p_scope->'spaceIds', '[]'::jsonb))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_scope_visible(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_scope_visible(jsonb) TO aris_app;
--> statement-breakpoint
ALTER TABLE plugin_install ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY plugin_install_read ON plugin_install FOR SELECT USING (org_id = current_setting('app.org_id', true) AND archived_at IS NULL
  AND (owner_user_id = current_setting('app.user_id', true) OR (owner_user_id IS NULL AND aris_scope_visible(scope))));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON plugin_install FROM aris_app;
--> statement-breakpoint
ALTER TABLE install_promotion_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY install_promotion_own ON install_promotion_request FOR SELECT USING (org_id = current_setting('app.org_id', true) AND requested_by = current_setting('app.user_id', true));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON install_promotion_request FROM aris_app;
--> statement-breakpoint
ALTER TABLE org_policy ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Người của phiên là owner/admin của công ty của phiên (bảng member không mở cho aris_app nên tra bằng SECURITY DEFINER).
CREATE OR REPLACE FUNCTION aris_is_org_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM member m WHERE m.user_id = current_setting('app.user_id', true)
                 AND m.organization_id = current_setting('app.org_id', true) AND m.role IN ('owner', 'admin'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_is_org_admin() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_is_org_admin() TO aris_app;
--> statement-breakpoint
-- Chỉ admin của công ty đọc qua tenant (internal_allow là sơ đồ mạng nội bộ); server đọc bằng systemDb.
CREATE POLICY org_policy_read ON org_policy FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_is_org_admin());
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON org_policy FROM aris_app;
--> statement-breakpoint
-- skill: install_id và source 'plugin' chỉ hệ thống đặt (mở rộng trigger của 0056; thân giữ nguyên các nhánh cũ).
CREATE OR REPLACE FUNCTION aris_guard_skill_admin() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.mandatory OR NEW.disabled_at IS NOT NULL OR NEW.disabled_by IS NOT NULL OR NEW.owner_kind <> 'user'
       OR NEW.install_id IS NOT NULL OR NEW.source = 'plugin' THEN
      RAISE EXCEPTION 'permission denied: owner_kind, mandatory, disabled_*, install_id, source plugin của skill chỉ hệ thống đặt' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.mandatory IS DISTINCT FROM OLD.mandatory OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at OR NEW.disabled_by IS DISTINCT FROM OLD.disabled_by
     OR NEW.owner_kind IS DISTINCT FROM OLD.owner_kind OR NEW.install_id IS DISTINCT FROM OLD.install_id
     OR (NEW.source IS DISTINCT FROM OLD.source AND (NEW.source = 'plugin' OR OLD.source = 'plugin')) THEN
    RAISE EXCEPTION 'permission denied: owner_kind, mandatory, disabled_*, install_id, source plugin của skill chỉ hệ thống đặt' USING ERRCODE = '42501';
  ELSIF OLD.install_id IS NOT NULL AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.body IS DISTINCT FROM OLD.body OR NEW.source_url IS DISTINCT FROM OLD.source_url OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.all_spaces IS DISTINCT FROM OLD.all_spaces) THEN
    -- Skill của bản cài plugin chỉ đọc qua tenant (muốn sửa thì nhân bản); cập nhật hay gỡ plugin đi systemDb.
    RAISE EXCEPTION 'permission denied: skill của plugin chỉ đọc' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- skill: tenant không xoá skill của bản cài plugin (gỡ plugin đi systemDb).
CREATE OR REPLACE FUNCTION aris_guard_plugin_skill_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user = 'aris_app' AND OLD.install_id IS NOT NULL THEN
    RAISE EXCEPTION 'permission denied: skill của plugin chỉ đọc' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER skill_plugin_delete_guard BEFORE DELETE ON skill FOR EACH ROW EXECUTE FUNCTION aris_guard_plugin_skill_delete();
