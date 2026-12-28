CREATE TABLE "channel_room" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"audience" text NOT NULL,
	"title" text NOT NULL,
	"primary_channel_id" text,
	"listen" text DEFAULT 'mention' NOT NULL,
	"instructions" text,
	"auto_policy" text DEFAULT 'ignore' NOT NULL,
	"digest_hours" integer DEFAULT 6 NOT NULL,
	"digest_due_at" timestamp with time zone,
	"digest_fails" integer DEFAULT 0 NOT NULL,
	"owner_id" text,
	"owner_accepted_at" timestamp with time zone,
	"aris_thread_id" text,
	"pass_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_room_platform_chk" CHECK ("channel_room"."platform" in ('telegram','zalo_personal','slack','lark')),
	CONSTRAINT "channel_room_audience_chk" CHECK ("channel_room"."audience" = 'guest' or ("channel_room"."audience" = 'member' and "channel_room"."platform" in ('slack','lark'))),
	CONSTRAINT "channel_room_listen_chk" CHECK ("channel_room"."listen" in ('mention','all')),
	CONSTRAINT "channel_room_policy_chk" CHECK ("channel_room"."auto_policy" in ('ignore','digest','always','human')),
	CONSTRAINT "channel_room_digest_chk" CHECK ("channel_room"."digest_hours" in (1,3,6,12,24) and "channel_room"."digest_fails" >= 0 and "channel_room"."pass_count" >= 0),
	CONSTRAINT "channel_room_owner_chk" CHECK ("channel_room"."owner_id" is null or "channel_room"."audience" = 'member'),
	CONSTRAINT "channel_room_accepted_chk" CHECK ("channel_room"."owner_accepted_at" is null or "channel_room"."owner_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "automated" text;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "room_id" text;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "external_msg_id" text;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "target_channel_id" text;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD COLUMN "room_id" text;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD COLUMN "room_joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "room_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_room_id_channel_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."channel_room"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "thread_room_uidx" ON "thread" USING btree ("room_id","bot_id") WHERE "thread"."kind" = 'room' and "thread"."room_id" is not null;--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_room_chk" CHECK (("thread"."kind" <> 'room' or ("thread"."bot_id" is not null and "thread"."user_id" is not null)) and ("thread"."room_id" is null or "thread"."kind" = 'room'));--> statement-breakpoint
ALTER TABLE "channel_room" ADD CONSTRAINT "channel_room_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_room" ADD CONSTRAINT "channel_room_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_room" ADD CONSTRAINT "channel_room_primary_channel_id_channel_id_fk" FOREIGN KEY ("primary_channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_room" ADD CONSTRAINT "channel_room_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_room" ADD CONSTRAINT "channel_room_aris_thread_id_thread_id_fk" FOREIGN KEY ("aris_thread_id") REFERENCES "public"."thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_room_ext_uidx" ON "channel_room" USING btree ("org_id","platform","external_id");--> statement-breakpoint
CREATE INDEX "channel_room_digest_idx" ON "channel_room" USING btree ("digest_due_at") WHERE "channel_room"."digest_due_at" is not null;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_room_id_channel_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."channel_room"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_target_channel_id_channel_id_fk" FOREIGN KEY ("target_channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_room_id_channel_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."channel_room"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_message_room_uidx" ON "channel_message" USING btree ("room_id","external_msg_id") WHERE "channel_message"."room_id" is not null and "channel_message"."external_msg_id" is not null;--> statement-breakpoint
CREATE INDEX "channel_message_room_idx" ON "channel_message" USING btree ("room_id","created_at") WHERE "channel_message"."room_id" is not null;--> statement-breakpoint
CREATE INDEX "channel_thread_room_idx" ON "channel_thread" USING btree ("room_id") WHERE "channel_thread"."room_id" is not null;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD CONSTRAINT "channel_contact_automated_chk" CHECK ("channel_contact"."automated" is null or "channel_contact"."automated" in ('platform','manual'));
--> statement-breakpoint
-- GĐ 6E3: phòng người xem được — phòng có hội thoại thuộc kênh người đó nối/trực (aris_channel_ids), hoặc người đó là chủ phòng; cùng công ty, còn ở space.
CREATE OR REPLACE FUNCTION aris_room_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id FROM channel_room r
  WHERE r.org_id = current_setting('app.org_id', true)
    AND r.space_id IN (SELECT aris_user_space_ids())
    AND (EXISTS (SELECT 1 FROM channel_thread t WHERE t.room_id = r.id AND t.channel_id IN (SELECT aris_channel_ids()))
      OR r.owner_id = current_setting('app.user_id', true))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_room_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_room_ids() TO aris_app;
--> statement-breakpoint
-- Phòng người đó sửa được cài đặt: phòng khách — người trực của một kênh trong phòng; phòng Thành viên — chủ phòng ĐÃ TỰ NHẬN hoặc người nối một kênh trong phòng
-- (người chỉ được mời chưa nhận không đổi được bot chính / hướng dẫn / gom của phòng người khác dựng).
CREATE OR REPLACE FUNCTION aris_room_edit_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id FROM channel_room r
  WHERE r.org_id = current_setting('app.org_id', true)
    AND r.space_id IN (SELECT aris_user_space_ids())
    AND CASE WHEN r.audience = 'guest'
      THEN EXISTS (SELECT 1 FROM channel_thread t WHERE t.room_id = r.id AND t.channel_id IN (SELECT aris_channel_ids()))
      ELSE (r.owner_id = current_setting('app.user_id', true) AND r.owner_accepted_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM channel_thread t JOIN channel c ON c.id = t.channel_id WHERE t.room_id = r.id AND c.owner_id = current_setting('app.user_id', true))
    END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_room_edit_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_room_edit_ids() TO aris_app;
--> statement-breakpoint
-- channel_room: tạo, xoá, cột hệ thống chỉ apps/channels (systemDb) hoặc API qua systemDb sau khi đã kiểm quyền bằng RLS.
ALTER TABLE channel_room ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_room FROM aris_app;
--> statement-breakpoint
GRANT SELECT (id, org_id, space_id, platform, external_id, audience, title, primary_channel_id, listen, instructions, auto_policy, digest_hours, owner_id, owner_accepted_at, created_at) ON channel_room TO aris_app;
--> statement-breakpoint
GRANT UPDATE (primary_channel_id, listen, instructions, auto_policy, digest_hours, owner_id) ON channel_room TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_room_read ON channel_room FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND id IN (SELECT aris_room_ids()));
--> statement-breakpoint
-- Chủ phòng hợp lệ: chỉ xét khi owner_id hoặc primary_channel_id khác dòng đang lưu (hàm đọc dòng trước khi sửa = OLD).
-- Khi đổi: chủ phòng (nếu có) đã gắn tài khoản ở kênh bot chính và còn ở space. SECURITY DEFINER vì channel_member_link có RLS riêng
-- (người nối kênh khác trong phòng không đọc được link của chủ phòng).
CREATE OR REPLACE FUNCTION aris_room_owner_ok(p_room text, p_owner text, p_primary text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM channel_room r WHERE r.id = p_room AND r.org_id = current_setting('app.org_id', true)
    AND ((r.owner_id IS NOT DISTINCT FROM p_owner AND r.primary_channel_id IS NOT DISTINCT FROM p_primary)
      OR p_owner IS NULL
      OR (EXISTS (SELECT 1 FROM channel_member_link l WHERE l.channel_id = p_primary AND l.user_id = p_owner AND l.org_id = r.org_id)
        AND EXISTS (SELECT 1 FROM space_member sm WHERE sm.space_id = r.space_id AND sm.user_id = p_owner))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_room_owner_ok(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_room_owner_ok(text, text, text) TO aris_app;
--> statement-breakpoint
-- Sau khi sửa vẫn phải còn quyền sửa (chủ phòng không tự trao phòng cho người khác); bot chính là kênh có hội thoại trong phòng;
-- chủ phòng là người đã gắn tài khoản ở kênh bot chính và còn ở space (aris_room_owner_ok).
CREATE POLICY channel_room_update ON channel_room FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND id IN (SELECT aris_room_edit_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND id IN (SELECT aris_room_edit_ids())
    -- aris_room_edit_ids() đọc dòng trước khi sửa (cùng snapshot lệnh): xét lại quyền theo owner_id mới của phòng Thành viên.
    AND (audience = 'guest' OR (owner_id = current_setting('app.user_id', true) AND owner_accepted_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM channel_thread t JOIN channel c ON c.id = t.channel_id WHERE t.room_id = channel_room.id AND c.owner_id = current_setting('app.user_id', true)))
    AND (primary_channel_id IS NULL OR primary_channel_id IN (SELECT t.channel_id FROM channel_thread t WHERE t.room_id = channel_room.id))
    AND aris_room_owner_ok(id, owner_id, primary_channel_id));
--> statement-breakpoint
-- Gác cập nhật phòng (một trigger để thứ tự chắc chắn). Không SECURITY DEFINER: chạy bằng aris_app, người nối luôn thấy hội thoại của kênh mình (channel_thread_staff).
-- 1) Đổi chủ phòng: owner_accepted_at — aris_app không có GRANT cột này; người nối chọn chính mình thì coi như đã nhận (now), chọn người khác → chưa nhận.
--    systemDb đổi chủ phòng mà không tự đặt owner_accepted_at → chưa nhận. Bỏ chủ phòng → chưa nhận.
-- 2) Đổi chủ phòng hay bot chính: thôi dùng thread phòng (aris_thread_id = null; API tạo thread phòng mới ở lượt sau, thread cũ giữ lịch sử).
-- 3) "Mọi tin" ở phòng Thành viên: chỉ người nối một kênh trong phòng bật (chủ phòng không tự bật), và chủ phòng phải đã nhận. systemDb được qua.
CREATE FUNCTION aris_room_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    IF current_user = 'aris_app' THEN
      NEW.owner_accepted_at := CASE WHEN NEW.owner_id = current_setting('app.user_id', true) THEN now() ELSE NULL END;
    ELSIF NEW.owner_accepted_at IS NOT DISTINCT FROM OLD.owner_accepted_at THEN
      NEW.owner_accepted_at := NULL;
    END IF;
  END IF;
  IF NEW.owner_id IS NULL THEN NEW.owner_accepted_at := NULL; END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id OR NEW.primary_channel_id IS DISTINCT FROM OLD.primary_channel_id THEN
    NEW.aris_thread_id := NULL;
  END IF;
  IF current_user = 'aris_app' AND NEW.audience = 'member' AND NEW.listen = 'all' AND OLD.listen IS DISTINCT FROM 'all' THEN
    IF NOT EXISTS (SELECT 1 FROM channel_thread t JOIN channel c ON c.id = t.channel_id
        WHERE t.room_id = NEW.id AND c.owner_id = current_setting('app.user_id', true)) THEN
      RAISE EXCEPTION 'Chỉ người nối kênh mới bật được Mọi tin' USING ERRCODE = '42501';
    END IF;
    IF NEW.owner_accepted_at IS NULL THEN
      RAISE EXCEPTION 'Chủ phòng chưa nhận' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER channel_room_guard BEFORE UPDATE ON channel_room FOR EACH ROW EXECUTE FUNCTION aris_room_guard();
--> statement-breakpoint
-- Hội thoại cùng phòng: người xem được phòng thấy và tiếp quản/trả cho bot được mọi hội thoại của phòng (room_id không GRANT UPDATE).
CREATE POLICY channel_thread_room ON channel_thread
  USING (org_id = current_setting('app.org_id', true) AND room_id IN (SELECT aris_room_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND room_id IN (SELECT aris_room_ids())
    AND (bot_id IS NULL OR bot_id IN (SELECT b.id FROM bot b JOIN channel c ON c.space_id = b.space_id WHERE c.id = channel_thread.channel_id)));
--> statement-breakpoint
CREATE POLICY channel_message_room_read ON channel_message FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND room_id IN (SELECT aris_room_ids()));
--> statement-breakpoint
-- Người xem phòng chỉ ĐỌC liên hệ thật sự xuất hiện trong phòng: người gửi của một tin có room_id thuộc phòng người đó xem được
-- (hội thoại nhóm không có contact_id nên chỉ xét theo tin). Khách nhắn riêng với kênh khác trong phòng: không thấy.
-- Không có quyền sửa qua phòng: chặn/đánh dấu tự động áp cả phòng đi qua API (kiểm aris_room_edit_ids bằng RLS) rồi systemDb (markRoomContactAutomated).
CREATE POLICY channel_contact_room ON channel_contact FOR SELECT
  USING (org_id = current_setting('app.org_id', true)
    AND id IN (SELECT m.contact_id FROM channel_message m WHERE m.room_id IN (SELECT aris_room_ids()) AND m.contact_id IS NOT NULL));
--> statement-breakpoint
-- channel_message: room_id, external_msg_id, target_channel_id không GRANT UPDATE (UPDATE chỉ text, draft từ 0061).
-- Người trực chèn tin của mình: room_id chỉ được là phòng của chính hội thoại đó (không cài tin vào phòng khác); không tự đặt mã tin nền tảng hay đích bot.
DROP POLICY channel_message_insert ON channel_message;
--> statement-breakpoint
CREATE POLICY channel_message_insert ON channel_message FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids())
    AND direction = 'out' AND sender = 'staff' AND staff_id = current_setting('app.user_id', true) AND contact_id IS NULL
    AND thread_id IN (SELECT ct.id FROM channel_thread ct WHERE ct.channel_id = channel_message.channel_id)
    AND (file_id IS NULL OR file_id IN (SELECT f.id FROM file f JOIN channel c ON c.space_id = f.space_id WHERE c.id = channel_message.channel_id))
    AND card IS NULL AND replaces_id IS NULL
    AND (room_id IS NULL OR room_id IN (SELECT ct.room_id FROM channel_thread ct WHERE ct.id = channel_message.thread_id))
    AND external_msg_id IS NULL AND target_channel_id IS NULL);
--> statement-breakpoint
-- ===== GĐ 6E3 (sửa sau review bảo mật): thread phòng kind 'room' — của chủ phòng với bot chính, tách khỏi thread riêng.
-- Đọc: chỉ người của thread (chủ phòng). Quản trị space, chủ bot không đọc (khác thread riêng). message_read, event_read đi theo thread nên tự theo.
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)
      OR (kind <> 'room' AND (user_id IS NULL
        OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
          AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))))));
--> statement-breakpoint
-- Tạo: aris_app không tạo thread phòng (API tạo bằng systemDb sau khi kiểm chủ phòng đã nhận).
DROP POLICY thread_insert ON thread;
--> statement-breakpoint
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind NOT IN ('channel', 'room') AND room_id IS NULL AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- Xoá: aris_app không xoá thread phòng. Sửa (next_seq khi chủ phòng duyệt thẻ, lượt phòng ghi tin): giữ như cũ, cột định danh có trigger gác bên dưới.
DROP POLICY thread_delete ON thread;
--> statement-breakpoint
CREATE POLICY thread_delete ON thread FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND kind NOT IN ('channel', 'room') AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- aris_app không đổi kind, room_id, người, bot của thread phòng, không biến thread khác thành thread phòng.
CREATE FUNCTION aris_guard_thread_room() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'room' OR NEW.room_id IS NOT NULL THEN
      RAISE EXCEPTION 'permission denied: thread phòng chỉ hệ thống tạo' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR ((OLD.kind = 'room') AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.bot_id IS DISTINCT FROM OLD.bot_id
      OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.org_id IS DISTINCT FROM OLD.org_id)) THEN
    RAISE EXCEPTION 'permission denied: thread phòng chỉ hệ thống sửa' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER thread_room_guard BEFORE INSERT OR UPDATE ON thread FOR EACH ROW EXECUTE FUNCTION aris_guard_thread_room();
--> statement-breakpoint
-- Lượt ở thread phòng của người khác: ẩn như thread (tiêu đề lượt là câu đầu của tin nhóm). SECURITY DEFINER vì thread_read đã ẩn chính các thread này.
CREATE OR REPLACE FUNCTION aris_foreign_room_thread_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id FROM thread t WHERE t.kind = 'room' AND t.org_id = current_setting('app.org_id', true)
    AND t.user_id IS DISTINCT FROM current_setting('app.user_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_foreign_room_thread_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_foreign_room_thread_ids() TO aris_app;
--> statement-breakpoint
DROP POLICY run_tenant ON run;
--> statement-breakpoint
CREATE POLICY run_tenant ON run
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id NOT IN (SELECT aris_guest_thread_ids())
    AND thread_id NOT IN (SELECT aris_foreign_room_thread_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id NOT IN (SELECT aris_guest_thread_ids())
    AND thread_id NOT IN (SELECT aris_foreign_room_thread_ids()));
