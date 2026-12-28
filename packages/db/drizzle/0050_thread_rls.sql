-- Quản trị space (owner, admin) của người đang đăng nhập; SECURITY DEFINER như aris_user_space_ids.
CREATE OR REPLACE FUNCTION aris_admin_space_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT sm.space_id FROM space_member sm
  WHERE sm.user_id = current_setting('app.user_id', true)
    AND sm.org_id = current_setting('app.org_id', true)
    AND sm.role IN ('owner', 'admin')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_admin_space_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_admin_space_ids() TO aris_app;
--> statement-breakpoint
DROP POLICY thread_tenant ON thread;
--> statement-breakpoint
-- Đọc: thread nhóm, thread của mình (thread cũ chưa gắn người như của chủ bot, chỉ còn trong dữ liệu test), hoặc mọi thread khi là quản trị space.
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true) OR space_id IN (SELECT aris_admin_space_ids())));
--> statement-breakpoint
-- Ghi: chỉ thread nhóm hoặc thread của chính mình. Quản trị xem thread người khác mà không ghi được.
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY thread_update ON thread FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY thread_delete ON thread FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY message_tenant ON message;
--> statement-breakpoint
-- Đọc tin theo thread đọc được (RLS của thread áp trong truy vấn con), nên quản trị đọc được tin thread người khác.
CREATE POLICY message_read ON message FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id IN (SELECT id FROM thread));
--> statement-breakpoint
-- Ghi tin chỉ vào thread ghi được (cùng điều kiện thread_update): quản trị không chèn, sửa, xoá tin ở thread người khác.
CREATE POLICY message_insert ON message FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY message_update ON message FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY message_delete ON message FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY event_tenant ON event;
--> statement-breakpoint
CREATE POLICY event_read ON event FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id IN (SELECT id FROM thread));
--> statement-breakpoint
CREATE POLICY event_insert ON event FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY event_update ON event FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY event_delete ON event FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY memory_document_tenant ON memory_document;
--> statement-breakpoint
-- Ghi chú riêng (scope bot) chỉ người của ghi chú đọc và ghi; memory chung cả space.
CREATE POLICY memory_document_tenant ON memory_document
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (scope = 'shared' OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (scope = 'shared' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY memory_revision_tenant ON memory_revision;
--> statement-breakpoint
CREATE POLICY memory_revision_tenant ON memory_revision
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND document_id IN (SELECT id FROM memory_document));
