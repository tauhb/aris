ALTER TABLE "message" ADD COLUMN "sealed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "thread_sealed_uq" ON "thread" USING btree ("bot_id","user_id") WHERE "thread"."kind" = 'sealed';--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_sealed_chk" CHECK ("thread"."kind" <> 'sealed' or ("thread"."bot_id" is not null and "thread"."user_id" is not null));--> statement-breakpoint
-- GĐ 3 đợt 4, trò chuyện mật. Các điều kiện đổi từ "loại trừ vài loại thread" sang "chỉ cho loại đã biết": loại thêm sau này tự là riêng tư.
-- Đọc: chủ bot, quản trị chỉ đọc hộ thread 'bot' và 'test'; thread nhóm và thread của chính mình như cũ.
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)
      OR (kind IN ('bot', 'test') AND (user_id IS NULL
        OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
          AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))))));
--> statement-breakpoint
DROP POLICY thread_insert ON thread;
--> statement-breakpoint
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind IN ('bot', 'test', 'group') AND room_id IS NULL AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- Thread mật chỉ runtime xoá (còn phải dừng phiên và xoá thư mục phiên trên đĩa).
DROP POLICY thread_delete ON thread;
--> statement-breakpoint
CREATE POLICY thread_delete ON thread FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND kind NOT IN ('channel', 'room', 'sealed') AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_foreign_room_thread_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id FROM thread t WHERE t.kind NOT IN ('bot', 'test', 'group', 'channel') AND t.org_id = current_setting('app.org_id', true)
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
    OR ((OLD.kind NOT IN ('bot', 'test', 'group', 'channel')) AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.bot_id IS DISTINCT FROM OLD.bot_id
      OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.org_id IS DISTINCT FROM OLD.org_id)) THEN
    RAISE EXCEPTION 'permission denied: thread riêng tư chỉ hệ thống sửa' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_run_private_to() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT CASE WHEN t.kind = 'channel' THEN '' WHEN t.kind NOT IN ('bot', 'test', 'group') THEN coalesce(t.user_id, '') END
    INTO NEW.private_to FROM thread t WHERE t.id = NEW.thread_id;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- message.sealed theo loại thread, tính lại ở mọi lần ghi cờ: việc nền chạy bằng kết nối hệ thống (RLS không chặn) dựa vào cờ này. Không tra được thread thì coi là mật.
CREATE FUNCTION aris_message_sealed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT t.kind = 'sealed' INTO NEW.sealed FROM thread t WHERE t.id = NEW.thread_id;
  NEW.sealed := coalesce(NEW.sealed, true);
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_message_sealed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER message_sealed BEFORE INSERT OR UPDATE OF sealed, thread_id ON message FOR EACH ROW EXECUTE FUNCTION aris_message_sealed();
