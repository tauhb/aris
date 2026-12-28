CREATE TABLE "api_key" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"secret_hash" text NOT NULL,
	"level" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_key_level_chk" CHECK ("api_key"."level" in ('read', 'run', 'manage'))
);
--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "api_key_id" text;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_prefix_uidx" ON "api_key" USING btree ("prefix");--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_hash_uidx" ON "api_key" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "api_key_space_user_idx" ON "api_key" USING btree ("space_id","user_id");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_api_chk" CHECK ("thread"."kind" <> 'api' or ("thread"."bot_id" is not null and "thread"."user_id" is not null));
--> statement-breakpoint
-- NC11: aris_app chỉ đọc cột thường và chỉ ghi revoked_at; tạo khoá và tra theo hash chạy bằng owner (systemDb) sau khi API đã kiểm.
-- Quyền mặc định (0001) cấp cả bảng cho aris_app nên phải thu hồi trước rồi cấp lại theo cột.
REVOKE ALL ON api_key FROM aris_app;
--> statement-breakpoint
GRANT SELECT (id, org_id, space_id, user_id, name, prefix, level, expires_at, last_used_at, revoked_at, created_at) ON api_key TO aris_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON api_key TO aris_app;
--> statement-breakpoint
ALTER TABLE api_key ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY api_key_read ON api_key FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (user_id = current_setting('app.user_id', true) OR space_id IN (SELECT aris_admin_space_ids())));
--> statement-breakpoint
CREATE POLICY api_key_revoke ON api_key FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (user_id = current_setting('app.user_id', true) OR space_id IN (SELECT aris_admin_space_ids())))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (user_id = current_setting('app.user_id', true) OR space_id IN (SELECT aris_admin_space_ids()))
    AND revoked_at IS NOT NULL);
--> statement-breakpoint
-- Thu hồi là cuối cùng: đã có revoked_at thì không ai (kể cả chủ khoá) xoá hay đổi được.
CREATE FUNCTION aris_guard_api_key_revoke() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'permission denied: khoá API đã thu hồi thì không đổi lại được' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER api_key_revoke_guard BEFORE UPDATE ON api_key FOR EACH ROW EXECUTE FUNCTION aris_guard_api_key_revoke();
--> statement-breakpoint
-- Thread 'api' (như 0065 thread_read / thread_insert, thêm 'api'): chỉ chủ thread đọc; aris_app không tạo.
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)
      OR (kind NOT IN ('room', 'api') AND (user_id IS NULL
        OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
          AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))))));
--> statement-breakpoint
DROP POLICY thread_insert ON thread;
--> statement-breakpoint
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind NOT IN ('channel', 'room', 'api') AND room_id IS NULL AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- Lượt ở thread phòng hoặc thread API của người khác: ẩn như thread (như 0065, thêm 'api').
CREATE OR REPLACE FUNCTION aris_foreign_room_thread_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id FROM thread t WHERE t.kind IN ('room', 'api') AND t.org_id = current_setting('app.org_id', true)
    AND t.user_id IS DISTINCT FROM current_setting('app.user_id', true)
$$;

--> statement-breakpoint
-- Gác định danh thread (như 0065 aris_guard_thread_room, mở rộng từ 'room' sang 'room' và 'api'): chủ thread api không đổi bot, người, space, org qua aris_app.
CREATE OR REPLACE FUNCTION aris_guard_thread_room() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'room' OR NEW.room_id IS NOT NULL THEN
      RAISE EXCEPTION 'permission denied: thread phòng chỉ hệ thống tạo' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR ((OLD.kind IN ('room', 'api')) AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.bot_id IS DISTINCT FROM OLD.bot_id
      OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.org_id IS DISTINCT FROM OLD.org_id)) THEN
    RAISE EXCEPTION 'permission denied: thread phòng và thread API chỉ hệ thống sửa' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
