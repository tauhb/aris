CREATE TABLE "audit_event" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"action" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connection_department" (
	"connection_id" text NOT NULL,
	"department_id" text NOT NULL,
	"org_id" text NOT NULL,
	CONSTRAINT "connection_department_connection_id_department_id_pk" PRIMARY KEY("connection_id","department_id")
);
--> statement-breakpoint
CREATE TABLE "connection_space" (
	"connection_id" text NOT NULL,
	"space_id" text NOT NULL,
	"org_id" text NOT NULL,
	CONSTRAINT "connection_space_connection_id_space_id_pk" PRIMARY KEY("connection_id","space_id")
);
--> statement-breakpoint
CREATE TABLE "department" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_department" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"department_id" text NOT NULL,
	CONSTRAINT "member_department_user_id_department_id_pk" PRIMARY KEY("user_id","department_id")
);
--> statement-breakpoint
CREATE TABLE "org_app_policy" (
	"org_id" text NOT NULL,
	"app_key" text NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"company_only" boolean DEFAULT false NOT NULL,
	"no_member_connect" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_app_policy_org_id_app_key_pk" PRIMARY KEY("org_id","app_key")
);
--> statement-breakpoint
CREATE TABLE "org_key" (
	"org_id" text PRIMARY KEY NOT NULL,
	"wrapped_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_department" (
	"skill_id" text NOT NULL,
	"department_id" text NOT NULL,
	"org_id" text NOT NULL,
	CONSTRAINT "skill_department_skill_id_department_id_pk" PRIMARY KEY("skill_id","department_id")
);
--> statement-breakpoint
CREATE TABLE "skill_promotion_request" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"skill_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_promotion_status_chk" CHECK ("skill_promotion_request"."status" in ('pending','approved','rejected'))
);
--> statement-breakpoint
DROP INDEX "skill_owner_name_uidx";--> statement-breakpoint
ALTER TABLE "skill" ALTER COLUMN "space_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "skills_only_assigned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "connectors_only_assigned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "permissions" text[] DEFAULT '{read}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "connection_all" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "disabled_by" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "owner_kind" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "mandatory" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "disabled_by" text;--> statement-breakpoint
ALTER TABLE "skill_bot" ADD COLUMN "assigned_by" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "user_id" text;--> statement-breakpoint
-- Lượt cũ chưa có người: chốt quy về chủ bot hiện tại trước khi có lượt chuyển chủ đầu tiên (chuyển chủ sau đó không kéo usage cũ sang chủ mới).
UPDATE "usage_record" u SET "user_id" = b."owner_id" FROM "bot" b WHERE b."id" = u."bot_id" AND b."org_id" = u."org_id" AND u."user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "owner_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_department" ADD CONSTRAINT "connection_department_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_department" ADD CONSTRAINT "connection_department_department_id_department_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."department"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_department" ADD CONSTRAINT "connection_department_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_space" ADD CONSTRAINT "connection_space_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_space" ADD CONSTRAINT "connection_space_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_space" ADD CONSTRAINT "connection_space_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "department" ADD CONSTRAINT "department_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_department" ADD CONSTRAINT "member_department_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_department" ADD CONSTRAINT "member_department_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_department" ADD CONSTRAINT "member_department_department_id_department_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."department"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_app_policy" ADD CONSTRAINT "org_app_policy_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_key" ADD CONSTRAINT "org_key_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_department" ADD CONSTRAINT "skill_department_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_department" ADD CONSTRAINT "skill_department_department_id_department_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."department"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_department" ADD CONSTRAINT "skill_department_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_promotion_request" ADD CONSTRAINT "skill_promotion_request_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_promotion_request" ADD CONSTRAINT "skill_promotion_request_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_promotion_request" ADD CONSTRAINT "skill_promotion_request_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_event_org_time_idx" ON "audit_event" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "department_name_uidx" ON "department" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "member_department_department_idx" ON "member_department" USING btree ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_promotion_pending_uidx" ON "skill_promotion_request" USING btree ("skill_id") WHERE "skill_promotion_request"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "skill_org_name_uidx" ON "skill" USING btree ("org_id","name") WHERE "skill"."archived_at" is null and "skill"."owner_kind" = 'org';--> statement-breakpoint
CREATE INDEX "usage_record_org_user_time_idx" ON "usage_record" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_owner_name_uidx" ON "skill" USING btree ("owner_user_id","name") WHERE "skill"."archived_at" is null and "skill"."owner_kind" = 'user';--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_permissions_chk" CHECK ("connection"."permissions" <@ array['read','write','send']::text[] and cardinality("connection"."permissions") > 0);--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_owner_kind_chk" CHECK ("skill"."owner_kind" in ('user','org') and (("skill"."owner_kind" = 'user') = ("skill"."space_id" is not null)));
--> statement-breakpoint
-- ===== RLS (viết tay). aris_app đã được cấp mặc định trên bảng mới (0001); thu hẹp theo từng bảng. =====
CREATE OR REPLACE FUNCTION aris_org_skill_visible(p_skill text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM skill s
    WHERE s.id = p_skill AND s.org_id = current_setting('app.org_id', true) AND s.owner_kind = 'org' AND s.archived_at IS NULL AND s.disabled_at IS NULL
      AND (s.all_spaces
        OR EXISTS (SELECT 1 FROM skill_space ss JOIN space_member sm ON sm.space_id = ss.space_id
                   WHERE ss.skill_id = s.id AND sm.user_id = current_setting('app.user_id', true))
        OR EXISTS (SELECT 1 FROM skill_department sd JOIN member_department md ON md.department_id = sd.department_id
                   WHERE sd.skill_id = s.id AND md.user_id = current_setting('app.user_id', true))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_org_skill_visible(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_org_skill_visible(text) TO aris_app;
--> statement-breakpoint
-- Khoá công ty bọc: chỉ trả cho đúng công ty của phiên; aris_app không có quyền SELECT bảng org_key.
CREATE OR REPLACE FUNCTION aris_org_key(p_org text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT wrapped_key FROM org_key WHERE org_id = p_org AND p_org = current_setting('app.org_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_org_key(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_org_key(text) TO aris_app;
--> statement-breakpoint
ALTER TABLE org_key ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON org_key FROM aris_app;
--> statement-breakpoint
-- skill: đọc skill cá nhân theo space (như 0025) hoặc skill công ty có phạm vi khớp; ghi chỉ skill cá nhân.
DROP POLICY skill_tenant ON skill;
--> statement-breakpoint
CREATE POLICY skill_read ON skill FOR SELECT USING (org_id = current_setting('app.org_id', true) AND (
  (owner_kind = 'user' AND space_id IN (SELECT aris_user_space_ids())) OR (owner_kind = 'org' AND aris_org_skill_visible(id))));
--> statement-breakpoint
CREATE POLICY skill_insert ON skill FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND owner_kind = 'user' AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY skill_update ON skill FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND owner_kind = 'user' AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND owner_kind = 'user' AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY skill_delete ON skill FOR DELETE USING (org_id = current_setting('app.org_id', true) AND owner_kind = 'user' AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
DROP POLICY skill_space_tenant ON skill_space;
--> statement-breakpoint
CREATE POLICY skill_space_read ON skill_space FOR SELECT USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill));
--> statement-breakpoint
CREATE POLICY skill_space_write ON skill_space FOR ALL
  USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill WHERE owner_kind = 'user'))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill WHERE owner_kind = 'user'));
--> statement-breakpoint
DROP POLICY skill_revision_tenant ON skill_revision;
--> statement-breakpoint
CREATE POLICY skill_revision_read ON skill_revision FOR SELECT USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill));
--> statement-breakpoint
CREATE POLICY skill_revision_write ON skill_revision FOR ALL
  USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill WHERE owner_kind = 'user'))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill WHERE owner_kind = 'user'));
--> statement-breakpoint
ALTER TABLE department ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY department_read ON department FOR SELECT USING (org_id = current_setting('app.org_id', true));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON department FROM aris_app;
--> statement-breakpoint
ALTER TABLE member_department ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY member_department_read ON member_department FOR SELECT USING (org_id = current_setting('app.org_id', true));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON member_department FROM aris_app;
--> statement-breakpoint
ALTER TABLE skill_department ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_department_read ON skill_department FOR SELECT USING (org_id = current_setting('app.org_id', true) AND skill_id IN (SELECT id FROM skill));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON skill_department FROM aris_app;
--> statement-breakpoint
ALTER TABLE skill_promotion_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_promotion_own ON skill_promotion_request FOR SELECT USING (org_id = current_setting('app.org_id', true) AND requested_by = current_setting('app.user_id', true));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON skill_promotion_request FROM aris_app;
--> statement-breakpoint
ALTER TABLE org_app_policy ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_app_policy_read ON org_app_policy FOR SELECT USING (org_id = current_setting('app.org_id', true));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON org_app_policy FROM aris_app;
--> statement-breakpoint
-- Phạm vi kết nối dùng chung và nhật ký: chỉ systemDb (API kiểm isAdminRole trước).
ALTER TABLE connection_space ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON connection_space FROM aris_app;
--> statement-breakpoint
ALTER TABLE connection_department ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON connection_department FROM aris_app;
--> statement-breakpoint
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON audit_event FROM aris_app;
--> statement-breakpoint
-- ===== Cột chỉ quản trị đặt (viết tay). aris_app vẫn INSERT/UPDATE được hàng của mình (connection_own, skill_*), nên chặn bằng trigger theo cột:
-- drizzle chèn đủ mọi cột (cột không đặt là DEFAULT) nên không dùng được quyền INSERT theo cột. systemDb (chủ bảng) không bị chặn.
CREATE OR REPLACE FUNCTION aris_guard_connection_admin() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.shared OR NEW.connection_all OR NEW.permissions IS DISTINCT FROM '{read}'::text[] OR NEW.disabled_at IS NOT NULL OR NEW.disabled_by IS NOT NULL THEN
      RAISE EXCEPTION 'permission denied: shared, permissions, connection_all, disabled_* của connection chỉ quản trị đặt' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.shared IS DISTINCT FROM OLD.shared OR NEW.connection_all IS DISTINCT FROM OLD.connection_all OR NEW.permissions IS DISTINCT FROM OLD.permissions
     OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at OR NEW.disabled_by IS DISTINCT FROM OLD.disabled_by THEN
    RAISE EXCEPTION 'permission denied: shared, permissions, connection_all, disabled_* của connection chỉ quản trị đặt' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER connection_admin_guard BEFORE INSERT OR UPDATE ON connection FOR EACH ROW EXECUTE FUNCTION aris_guard_connection_admin();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_guard_skill_admin() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.mandatory OR NEW.disabled_at IS NOT NULL OR NEW.disabled_by IS NOT NULL OR NEW.owner_kind <> 'user' THEN
      RAISE EXCEPTION 'permission denied: owner_kind, mandatory, disabled_* của skill chỉ quản trị đặt' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.mandatory IS DISTINCT FROM OLD.mandatory OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at OR NEW.disabled_by IS DISTINCT FROM OLD.disabled_by
     OR NEW.owner_kind IS DISTINCT FROM OLD.owner_kind THEN
    RAISE EXCEPTION 'permission denied: owner_kind, mandatory, disabled_* của skill chỉ quản trị đặt' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER skill_admin_guard BEFORE INSERT OR UPDATE ON skill FOR EACH ROW EXECUTE FUNCTION aris_guard_skill_admin();
--> statement-breakpoint
-- skill_bot: hàng ghi qua tenant phải trỏ tới skill cùng tổ chức với hàng (RLS skill ẩn skill tổ chức khác nên tra bằng SECURITY DEFINER).
CREATE OR REPLACE FUNCTION aris_skill_org(p_skill text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT org_id FROM skill WHERE id = p_skill
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_skill_org(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_skill_org(text) TO aris_app;
--> statement-breakpoint
DROP POLICY skill_bot_tenant ON skill_bot;
--> statement-breakpoint
CREATE POLICY skill_bot_tenant ON skill_bot
  USING (org_id = current_setting('app.org_id', true) AND bot_id IN (SELECT id FROM bot WHERE space_id IN (SELECT aris_user_space_ids())))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND bot_id IN (SELECT id FROM bot WHERE space_id IN (SELECT aris_user_space_ids()))
    AND aris_skill_org(skill_id) = org_id);
--> statement-breakpoint
-- ===== Chuyển chủ bot: thread của chủ cũ được đánh dấu owner_hidden; chủ bot (khác người của thread) không đọc thread đó nữa.
-- Như 0052; chủ bot (kể cả khi cũng là quản trị space) không đọc thread owner_hidden của người khác; người của thread vẫn đọc. message_read, event_read đi theo thread (thread_id IN (SELECT id FROM thread)) nên tự theo.
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)
      OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
        AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))));
--> statement-breakpoint
-- owner_hidden chỉ hệ thống đặt (chuyển chủ trong trang quản trị); aris_app không chèn hay đổi được.
CREATE OR REPLACE FUNCTION aris_guard_thread_hidden() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF (TG_OP = 'INSERT' AND NEW.owner_hidden) OR (TG_OP = 'UPDATE' AND NEW.owner_hidden IS DISTINCT FROM OLD.owner_hidden) THEN
    RAISE EXCEPTION 'permission denied: owner_hidden của thread chỉ hệ thống đặt' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER thread_hidden_guard BEFORE INSERT OR UPDATE ON thread FOR EACH ROW EXECUTE FUNCTION aris_guard_thread_hidden();
