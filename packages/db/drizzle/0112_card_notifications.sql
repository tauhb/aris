ALTER TABLE "waiting_card" ADD COLUMN "notification_key" text;--> statement-breakpoint
CREATE INDEX "waiting_card_notification_idx" ON "waiting_card" USING btree ("notification_key") WHERE "waiting_card"."closed_at" is null;
--> statement-breakpoint
-- Thẻ đóng theo mọi đường (duyệt, từ chối, hết hạn, Dừng, API đóng, xoá tin) hoặc đổi người nhận: hết thẻ mở cùng khoá thì đóng thông báo "Cần bạn" và lời nhắc.
-- Đặt ở trigger để không đường nào bị sót; khoá tư vấn chung với notifyCard để hai giao dịch đóng cùng lúc vẫn có một bên thấy là thẻ cuối.
CREATE OR REPLACE FUNCTION aris_waiting_card_resolve() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.notification_key IS NULL OR OLD.closed_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.closed_at IS NULL AND NEW.assignee_user_id = OLD.assignee_user_id THEN RETURN NULL; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.notification_key, 0));
  IF EXISTS (SELECT 1 FROM public.waiting_card w WHERE w.notification_key = OLD.notification_key AND w.assignee_user_id = OLD.assignee_user_id AND w.closed_at IS NULL) THEN
    RETURN NULL;
  END IF;
  UPDATE public.notification SET resolved_at = now()
  WHERE org_id = OLD.org_id AND user_id = OLD.assignee_user_id AND resolved_at IS NULL
    AND dedupe_key IN (OLD.notification_key, OLD.notification_key || ':remind');
  IF FOUND THEN PERFORM pg_notify('aris_events', 'user:' || OLD.assignee_user_id); END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER waiting_card_resolve AFTER UPDATE OF closed_at, assignee_user_id OR DELETE ON waiting_card
  FOR EACH ROW EXECUTE FUNCTION aris_waiting_card_resolve();
