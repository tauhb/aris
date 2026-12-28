ALTER TABLE "run" ADD COLUMN "private_to" text;--> statement-breakpoint
-- NC11: run_tenant cũ loại lượt bằng `thread_id NOT IN (danh sách thread khách / thread phòng, API của người khác)`. Danh sách tính lại
-- mỗi truy vấn và quét cả bảng thread của công ty: 200.000 thread API làm mỗi truy vấn run chậm ~130 ms. Thay bằng cột private_to
-- trên chính dòng run, trigger điền từ thread (kind và chủ của thread phòng/API không đổi được qua aris_app, xem aris_guard_thread_room).
CREATE OR REPLACE FUNCTION aris_run_private_to() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT CASE WHEN t.kind = 'channel' THEN '' WHEN t.kind IN ('room', 'api') THEN coalesce(t.user_id, '') END
    INTO NEW.private_to FROM thread t WHERE t.id = NEW.thread_id;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_run_private_to() FROM PUBLIC;
--> statement-breakpoint
-- '' không bao giờ khớp (kể cả khi app.user_id trống): lượt khách và thread phòng không chủ luôn ẩn với aris_app.
-- Mọi INSERT/UPDATE đều tính lại: aris_app không tự đặt private_to được.
CREATE TRIGGER aris_run_private_to BEFORE INSERT OR UPDATE ON run FOR EACH ROW EXECUTE FUNCTION aris_run_private_to();
--> statement-breakpoint
UPDATE run r SET private_to = CASE WHEN t.kind = 'channel' THEN '' ELSE coalesce(t.user_id, '') END
  FROM thread t WHERE t.id = r.thread_id AND t.kind IN ('channel', 'room', 'api');
--> statement-breakpoint
DROP POLICY run_tenant ON run;
--> statement-breakpoint
CREATE POLICY run_tenant ON run
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (private_to IS NULL OR (private_to <> '' AND private_to = current_setting('app.user_id', true))))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (private_to IS NULL OR (private_to <> '' AND private_to = current_setting('app.user_id', true))));
