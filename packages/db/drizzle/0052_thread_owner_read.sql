-- Bot mà người đang đăng nhập là chủ; SECURITY DEFINER như aris_admin_space_ids (bảng bot có RLS riêng).
CREATE OR REPLACE FUNCTION aris_owned_bot_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT b.id FROM bot b
  WHERE b.owner_id = current_setting('app.user_id', true)
    AND b.org_id = current_setting('app.org_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_owned_bot_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_owned_bot_ids() TO aris_app;
--> statement-breakpoint
DROP POLICY thread_read ON thread;
--> statement-breakpoint
-- Đọc: như 0050, thêm thread của người khác với bot mình làm chủ (chủ bot xem chỉ đọc). Policy ghi không đổi; message_read, event_read đi theo thread.
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true) OR space_id IN (SELECT aris_admin_space_ids())
      OR bot_id IN (SELECT aris_owned_bot_ids())));
