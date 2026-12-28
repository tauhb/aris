CREATE TABLE "approval_delegate" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"from_user_id" text NOT NULL,
	"to_user_id" text NOT NULL,
	"away_from" date,
	"away_until" date,
	"on_reminder" boolean DEFAULT true NOT NULL,
	"include_critical" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "approval_delegate_self_check" CHECK ("approval_delegate"."from_user_id" <> "approval_delegate"."to_user_id"),
	CONSTRAINT "approval_delegate_away_check" CHECK (("approval_delegate"."away_from" is null) = ("approval_delegate"."away_until" is null) and ("approval_delegate"."away_from" is null or "approval_delegate"."away_until" >= "approval_delegate"."away_from"))
);
--> statement-breakpoint
CREATE TABLE "routine_permit" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"routine_id" text NOT NULL,
	"tool" text NOT NULL,
	"permit_key" text NOT NULL,
	"label" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"suspended_at" timestamp with time zone,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "waiting_card_recipient" (
	"message_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"reason" text NOT NULL,
	"for_user_id" text,
	"notification_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiting_card_recipient_message_id_user_id_pk" PRIMARY KEY("message_id","user_id"),
	CONSTRAINT "waiting_card_recipient_reason_check" CHECK ("waiting_card_recipient"."reason" in ('named','delegate'))
);
--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "decided_for" text;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "approver_ids" text[];--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "forwarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "delegation" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "permit_key" text;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "permit_label" text;--> statement-breakpoint
ALTER TABLE "routine" ADD COLUMN "permit_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_run" ADD COLUMN "permit_epoch" integer;--> statement-breakpoint
ALTER TABLE "approval_delegate" ADD CONSTRAINT "approval_delegate_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_delegate" ADD CONSTRAINT "approval_delegate_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_delegate" ADD CONSTRAINT "approval_delegate_from_user_id_user_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_delegate" ADD CONSTRAINT "approval_delegate_to_user_id_user_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_permit" ADD CONSTRAINT "routine_permit_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_permit" ADD CONSTRAINT "routine_permit_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_permit" ADD CONSTRAINT "routine_permit_routine_id_routine_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routine"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card_recipient" ADD CONSTRAINT "waiting_card_recipient_message_id_waiting_card_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."waiting_card"("message_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card_recipient" ADD CONSTRAINT "waiting_card_recipient_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card_recipient" ADD CONSTRAINT "waiting_card_recipient_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card_recipient" ADD CONSTRAINT "waiting_card_recipient_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_delegate_active_uidx" ON "approval_delegate" USING btree ("space_id","from_user_id") WHERE "approval_delegate"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_permit_key_uidx" ON "routine_permit" USING btree ("routine_id","permit_key");--> statement-breakpoint
CREATE INDEX "waiting_card_recipient_user_idx" ON "waiting_card_recipient" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_delegation_check" CHECK ("approval_decision"."delegation" in ('never','critical','normal'));--> statement-breakpoint
-- Ba bảng mới: người trong cuộc chỉ đọc; mọi ghi đi qua hệ thống (runtime, hoặc API sau khi kiểm quyền).
ALTER TABLE waiting_card_recipient ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE approval_delegate ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE routine_permit ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON waiting_card_recipient, approval_delegate, routine_permit FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON waiting_card_recipient, approval_delegate, routine_permit TO aris_app;
--> statement-breakpoint
CREATE POLICY waiting_card_recipient_read ON waiting_card_recipient FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
-- Người nhận thêm đọc được đúng dòng thẻ. Policy của message, thread không đổi.
DROP POLICY waiting_card_read ON waiting_card;
--> statement-breakpoint
CREATE POLICY waiting_card_read ON waiting_card FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND (assignee_user_id = current_setting('app.user_id', true)
    OR message_id IN (SELECT message_id FROM public.waiting_card_recipient WHERE user_id = current_setting('app.user_id', true))));
--> statement-breakpoint
CREATE POLICY approval_delegate_read ON approval_delegate FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND (from_user_id = current_setting('app.user_id', true) OR to_user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY routine_permit_read ON routine_permit FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND routine_id IN (SELECT id FROM public.routine));
--> statement-breakpoint
-- Đóng thông báo "Cần bạn" và lời nhắc của một người khi không còn thẻ mở cùng khoá mà họ là người nhận (assignee hoặc người nhận thêm).
CREATE OR REPLACE FUNCTION aris_resolve_card_notification(p_org text, p_user text, p_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_key IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_key, 0));
  IF EXISTS (SELECT 1 FROM public.waiting_card w WHERE w.notification_key = p_key AND w.closed_at IS NULL
    AND (w.assignee_user_id = p_user OR EXISTS (SELECT 1 FROM public.waiting_card_recipient r WHERE r.message_id = w.message_id AND r.user_id = p_user))) THEN
    RETURN;
  END IF;
  UPDATE public.notification SET resolved_at = now()
  WHERE org_id = p_org AND user_id = p_user AND resolved_at IS NULL AND dedupe_key IN (p_key, p_key || ':remind');
  IF FOUND THEN PERFORM pg_notify('aris_events', 'user:' || p_user); END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_resolve_card_notification(text, text, text) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_waiting_card_resolve() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  IF OLD.closed_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.closed_at IS NULL AND NEW.assignee_user_id = OLD.assignee_user_id THEN RETURN NULL; END IF;
    -- Thẻ đóng: cả mọi người nhận thêm. Xoá thẻ thì trigger của dòng người nhận lo (xoá theo).
    IF NEW.closed_at IS NOT NULL THEN
      FOR r IN SELECT user_id, notification_key FROM public.waiting_card_recipient WHERE message_id = OLD.message_id ORDER BY user_id LOOP
        PERFORM aris_resolve_card_notification(OLD.org_id, r.user_id, r.notification_key);
      END LOOP;
    END IF;
  END IF;
  PERFORM aris_resolve_card_notification(OLD.org_id, OLD.assignee_user_id, OLD.notification_key);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_card_recipient_removed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM aris_resolve_card_notification(OLD.org_id, OLD.user_id, OLD.notification_key);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER waiting_card_recipient_removed AFTER DELETE ON waiting_card_recipient
  FOR EACH ROW EXECUTE FUNCTION aris_card_recipient_removed();
--> statement-breakpoint
-- Chỉ dẫn hoặc lịch của routine đổi: quyền duyệt trước tạm ngưng, thẻ đang chờ không tạo được quyền mới.
CREATE OR REPLACE FUNCTION aris_routine_permit_epoch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.instruction IS DISTINCT FROM OLD.instruction OR NEW.trigger IS DISTINCT FROM OLD.trigger THEN
    NEW.permit_epoch := OLD.permit_epoch + 1;
    UPDATE public.routine_permit SET suspended_at = now() WHERE routine_id = OLD.id AND suspended_at IS NULL;
  END IF;
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    DELETE FROM public.routine_permit WHERE routine_id = OLD.id;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER routine_permit_epoch BEFORE UPDATE ON routine FOR EACH ROW EXECUTE FUNCTION aris_routine_permit_epoch();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_bot_owner_permits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    DELETE FROM public.routine_permit WHERE routine_id IN (SELECT id FROM public.routine WHERE bot_id = OLD.id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bot_owner_permits AFTER UPDATE OF owner_id ON bot FOR EACH ROW EXECUTE FUNCTION aris_bot_owner_permits();
--> statement-breakpoint
-- Rời space: mất quyền routine đã đặt, mất uỷ quyền cả hai chiều, mất chỗ nhận thẻ.
CREATE OR REPLACE FUNCTION aris_member_left_approvals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.routine_permit WHERE space_id = OLD.space_id AND created_by = OLD.user_id;
  UPDATE public.approval_delegate SET revoked_at = now() WHERE space_id = OLD.space_id AND revoked_at IS NULL AND (from_user_id = OLD.user_id OR to_user_id = OLD.user_id);
  DELETE FROM public.waiting_card_recipient WHERE space_id = OLD.space_id AND (user_id = OLD.user_id OR for_user_id = OLD.user_id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER member_left_approvals AFTER DELETE ON space_member FOR EACH ROW EXECUTE FUNCTION aris_member_left_approvals();
