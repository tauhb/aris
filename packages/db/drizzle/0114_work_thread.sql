ALTER TABLE "thread" ADD CONSTRAINT "thread_work_chk" CHECK ("thread"."kind" <> 'work' or ("thread"."bot_id" is not null and "thread"."user_id" is not null));--> statement-breakpoint
-- GĐ 1 §10: thread 'work' (phiên việc nền) như thread 'api' (0076, 0077): chỉ người của thread đọc; aris_app không tạo, không đổi định danh.
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)
      OR (kind NOT IN ('room', 'api', 'work') AND (user_id IS NULL
        OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
          AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))))));
--> statement-breakpoint
DROP POLICY thread_insert ON thread;
--> statement-breakpoint
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind NOT IN ('channel', 'room', 'api', 'work') AND room_id IS NULL AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_foreign_room_thread_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id FROM thread t WHERE t.kind IN ('room', 'api', 'work') AND t.org_id = current_setting('app.org_id', true)
    AND t.user_id IS DISTINCT FROM current_setting('app.user_id', true)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_guard_thread_room() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'room' OR NEW.room_id IS NOT NULL THEN
      RAISE EXCEPTION 'permission denied: thread phòng chỉ hệ thống tạo' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR ((OLD.kind IN ('room', 'api', 'work')) AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.bot_id IS DISTINCT FROM OLD.bot_id
      OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.org_id IS DISTINCT FROM OLD.org_id)) THEN
    RAISE EXCEPTION 'permission denied: thread phòng, thread API và thread việc nền chỉ hệ thống sửa' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Không backfill: chưa có thread 'work' nào trước migration này.
CREATE OR REPLACE FUNCTION aris_run_private_to() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT CASE WHEN t.kind = 'channel' THEN '' WHEN t.kind IN ('room', 'api', 'work') THEN coalesce(t.user_id, '') END
    INTO NEW.private_to FROM thread t WHERE t.id = NEW.thread_id;
  RETURN NEW;
END $$;
