CREATE TABLE "channel" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"default_bot_id" text,
	"auto_reply_strangers" boolean NOT NULL,
	"docs_only" boolean DEFAULT false NOT NULL,
	"approve_before_send" boolean DEFAULT false NOT NULL,
	"handoff_phrases" text[] DEFAULT '{"gặp nhân viên","người thật","khiếu nại","hoàn tiền"}'::text[] NOT NULL,
	"limit_per_hour" integer DEFAULT 20 NOT NULL,
	"limit_per_day" integer DEFAULT 100 NOT NULL,
	"token_cap_day" integer DEFAULT 200000 NOT NULL,
	"credential" text NOT NULL,
	"external_ref" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"status_detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_kind_chk" CHECK ("channel"."kind" in ('telegram','zalo_personal')),
	CONSTRAINT "channel_status_chk" CHECK ("channel"."status" in ('connected','disconnected','kicked'))
);
--> statement-breakpoint
CREATE TABLE "channel_contact" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"external_id" text NOT NULL,
	"display_name" text NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_contact_state_chk" CHECK ("channel_contact"."state" in ('new','allowed','blocked'))
);
--> statement-breakpoint
CREATE TABLE "channel_member" (
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_member_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "channel_message" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"direction" text NOT NULL,
	"sender" text NOT NULL,
	"contact_id" text,
	"staff_id" text,
	"text" text,
	"file_id" text,
	"external_id" text,
	"draft" boolean DEFAULT false NOT NULL,
	"mentions_bot" boolean DEFAULT false NOT NULL,
	"seen_by_bot" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_outbox" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"message_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_read" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_read_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "channel_thread" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text,
	"contact_id" text,
	"bot_id" text,
	"assignee_id" text,
	"state" text DEFAULT 'bot' NOT NULL,
	"human_until" timestamp with time zone,
	"limit_override_day" text,
	"aris_thread_id" text,
	"turn_due_at" timestamp with time zone,
	"turn_started_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_thread_kind_chk" CHECK ("channel_thread"."kind" in ('direct','group')),
	CONSTRAINT "channel_thread_state_chk" CHECK ("channel_thread"."state" in ('bot','human','limited','pending_group','needs_human'))
);
--> statement-breakpoint
CREATE TABLE "channel_usage" (
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"contact_id" text DEFAULT '' NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "folder" text;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_default_bot_id_bot_id_fk" FOREIGN KEY ("default_bot_id") REFERENCES "public"."bot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD CONSTRAINT "channel_contact_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD CONSTRAINT "channel_contact_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member" ADD CONSTRAINT "channel_member_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member" ADD CONSTRAINT "channel_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member" ADD CONSTRAINT "channel_member_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_thread_id_channel_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_contact_id_channel_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."channel_contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_staff_id_user_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_message_id_channel_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."channel_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_read" ADD CONSTRAINT "channel_read_thread_id_channel_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_read" ADD CONSTRAINT "channel_read_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_read" ADD CONSTRAINT "channel_read_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_contact_id_channel_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."channel_contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_assignee_id_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD CONSTRAINT "channel_thread_aris_thread_id_thread_id_fk" FOREIGN KEY ("aris_thread_id") REFERENCES "public"."thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_usage" ADD CONSTRAINT "channel_usage_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_usage" ADD CONSTRAINT "channel_usage_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_usage" ADD CONSTRAINT "channel_usage_thread_id_channel_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_ref_uidx" ON "channel" USING btree ("kind","external_ref");--> statement-breakpoint
CREATE INDEX "channel_space_idx" ON "channel" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_contact_ext_uidx" ON "channel_contact" USING btree ("channel_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_message_in_uidx" ON "channel_message" USING btree ("thread_id","external_id") WHERE "channel_message"."direction" = 'in' and "channel_message"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "channel_message_thread_idx" ON "channel_message" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_outbox_msg_uidx" ON "channel_outbox" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "channel_outbox_due_idx" ON "channel_outbox" USING btree ("state","next_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_thread_ext_uidx" ON "channel_thread" USING btree ("channel_id","external_id");--> statement-breakpoint
CREATE INDEX "channel_thread_due_idx" ON "channel_thread" USING btree ("turn_due_at") WHERE "channel_thread"."turn_due_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_usage_uidx" ON "channel_usage" USING btree ("thread_id","contact_id","hour");--> statement-breakpoint
CREATE INDEX "channel_usage_contact_idx" ON "channel_usage" USING btree ("contact_id","hour");
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_folder_chk" CHECK ("file"."folder" IS NULL OR "file"."folder" = 'cho-khach');
--> statement-breakpoint
-- Kênh người đang đăng nhập nối hoặc trực, trong space người đó còn là thành viên. SECURITY DEFINER vì channel_member có RLS riêng.
CREATE OR REPLACE FUNCTION aris_channel_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM channel c
  WHERE c.org_id = current_setting('app.org_id', true)
    AND c.space_id IN (SELECT aris_user_space_ids())
    AND (c.owner_id = current_setting('app.user_id', true)
      OR EXISTS (SELECT 1 FROM channel_member m WHERE m.channel_id = c.id AND m.user_id = current_setting('app.user_id', true)))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_channel_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_channel_ids() TO aris_app;
--> statement-breakpoint
-- Thread hệ thống của lượt khách (kind 'channel'): chỉ hệ thống đọc. Dùng để loại khỏi thread_read và run_tenant.
CREATE OR REPLACE FUNCTION aris_guest_thread_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id FROM thread t WHERE t.kind = 'channel' AND t.org_id = current_setting('app.org_id', true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_guest_thread_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_guest_thread_ids() TO aris_app;
--> statement-breakpoint
-- channel: thành viên space đọc (trừ credential), quản trị công ty đọc danh sách; chỉ người nối sửa cài đặt. Tạo, xoá, đổi trạng thái, credential: chỉ apps/channels (systemDb).
ALTER TABLE channel ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel FROM aris_app;
--> statement-breakpoint
GRANT SELECT (id, org_id, space_id, owner_id, kind, name, default_bot_id, auto_reply_strangers, docs_only, approve_before_send, handoff_phrases,
  limit_per_hour, limit_per_day, token_cap_day, external_ref, status, status_detail, created_at) ON channel TO aris_app;
--> statement-breakpoint
GRANT UPDATE (name, default_bot_id, auto_reply_strangers, docs_only, approve_before_send, handoff_phrases, limit_per_hour, limit_per_day, token_cap_day) ON channel TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_read ON channel FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND (space_id IN (SELECT aris_user_space_ids()) OR aris_is_org_admin()));
--> statement-breakpoint
CREATE POLICY channel_update ON channel FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND owner_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND owner_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (default_bot_id IS NULL OR default_bot_id IN (SELECT b.id FROM bot b WHERE b.space_id = channel.space_id)));
--> statement-breakpoint
-- Người trực: người của kênh đọc; chỉ người nối thêm, bớt.
ALTER TABLE channel_member ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE ON channel_member FROM aris_app;
--> statement-breakpoint
CREATE POLICY channel_member_read ON channel_member FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
CREATE POLICY channel_member_insert ON channel_member FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND added_by = current_setting('app.user_id', true)
    AND channel_id IN (SELECT c.id FROM channel c WHERE c.owner_id = current_setting('app.user_id', true) AND c.space_id IN (SELECT aris_user_space_ids()))
    AND user_id IN (SELECT sm.user_id FROM space_member sm JOIN channel c ON c.space_id = sm.space_id WHERE c.id = channel_member.channel_id));
--> statement-breakpoint
CREATE POLICY channel_member_delete ON channel_member FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT id FROM channel WHERE owner_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- Khách, hội thoại, tin, hàng đợi, đếm: chỉ người nối và người trực. Quản trị công ty không có policy nào ở đây.
ALTER TABLE channel_contact ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON channel_contact FROM aris_app;
--> statement-breakpoint
GRANT UPDATE (state) ON channel_contact TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_contact_staff ON channel_contact
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
ALTER TABLE channel_thread ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON channel_thread FROM aris_app;
--> statement-breakpoint
GRANT UPDATE (bot_id, assignee_id, state, human_until, limit_override_day, turn_due_at) ON channel_thread TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_thread_staff ON channel_thread
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids())
    AND (bot_id IS NULL OR bot_id IN (SELECT b.id FROM bot b JOIN channel c ON c.space_id = b.space_id WHERE c.id = channel_thread.channel_id)));
--> statement-breakpoint
ALTER TABLE channel_message ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE ON channel_message FROM aris_app;
--> statement-breakpoint
GRANT UPDATE (text, draft) ON channel_message TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_message_read ON channel_message FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
-- Người trực chỉ chèn tin của chính mình gửi ra.
CREATE POLICY channel_message_insert ON channel_message FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids())
    AND direction = 'out' AND sender = 'staff' AND staff_id = current_setting('app.user_id', true) AND contact_id IS NULL
    AND thread_id IN (SELECT ct.id FROM channel_thread ct WHERE ct.channel_id = channel_message.channel_id)
    AND (file_id IS NULL OR file_id IN (SELECT f.id FROM file f JOIN channel c ON c.space_id = f.space_id WHERE c.id = channel_message.channel_id)));
--> statement-breakpoint
-- Sửa, bỏ: chỉ nháp của bot chờ duyệt.
CREATE POLICY channel_message_update ON channel_message FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()) AND draft)
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
CREATE POLICY channel_message_delete ON channel_message FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()) AND draft);
--> statement-breakpoint
ALTER TABLE channel_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON channel_outbox FROM aris_app;
--> statement-breakpoint
GRANT UPDATE (state, attempts, next_at, last_error) ON channel_outbox TO aris_app;
--> statement-breakpoint
-- API (người trực gửi, Gửi lại, duyệt nháp) chèn hàng đợi bằng aris_app: chỉ cho tin gửi ra, không nháp, cùng kênh.
CREATE POLICY channel_outbox_staff ON channel_outbox
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids())
    AND message_id IN (SELECT m.id FROM channel_message m WHERE m.channel_id = channel_outbox.channel_id AND m.direction = 'out' AND NOT m.draft));
--> statement-breakpoint
ALTER TABLE channel_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON channel_usage FROM aris_app;
--> statement-breakpoint
CREATE POLICY channel_usage_staff ON channel_usage FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
ALTER TABLE channel_read ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY channel_read_own ON channel_read
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true) AND thread_id IN (SELECT id FROM channel_thread))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true) AND thread_id IN (SELECT id FROM channel_thread));
--> statement-breakpoint
-- Thread khách: như 0056, thêm điều kiện kind <> 'channel' (message_read, event_read đi theo thread nên tự theo).
DROP POLICY thread_read ON thread;
--> statement-breakpoint
CREATE POLICY thread_read ON thread FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)
      OR ((space_id IN (SELECT aris_admin_space_ids()) OR bot_id IN (SELECT aris_owned_bot_ids()))
        AND NOT (owner_hidden AND bot_id IN (SELECT aris_owned_bot_ids())))));
--> statement-breakpoint
DROP POLICY thread_insert ON thread;
--> statement-breakpoint
CREATE POLICY thread_insert ON thread FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- Lượt khách không hiện ở Hoạt động (tiêu đề lượt là câu đầu của khách).
DROP POLICY run_tenant ON run;
--> statement-breakpoint
CREATE POLICY run_tenant ON run
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id NOT IN (SELECT aris_guest_thread_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND thread_id NOT IN (SELECT aris_guest_thread_ids()));
--> statement-breakpoint
-- thread_update, thread_delete: như 0050, thêm kind <> 'channel'.
DROP POLICY thread_update ON thread;
--> statement-breakpoint
CREATE POLICY thread_update ON thread FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY thread_delete ON thread;
--> statement-breakpoint
CREATE POLICY thread_delete ON thread FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND kind <> 'channel' AND space_id IN (SELECT aris_user_space_ids())
    AND (kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- approval_decision (0027): như cũ, thêm run đọc được (run_tenant đã loại lượt khách).
DROP POLICY approval_decision_tenant ON approval_decision;
--> statement-breakpoint
CREATE POLICY approval_decision_tenant ON approval_decision
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND run_id IN (SELECT id FROM run));
