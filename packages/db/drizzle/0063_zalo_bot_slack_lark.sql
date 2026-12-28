CREATE TABLE "channel_file_link" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"file_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"max_uses" integer DEFAULT 3 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_member_link" (
	"channel_id" text NOT NULL,
	"external_user_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"email" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_member_link_channel_id_external_user_id_pk" PRIMARY KEY("channel_id","external_user_id")
);
--> statement-breakpoint
CREATE TABLE "channel_member_run" (
	"run_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"external_user_id" text NOT NULL,
	"aris_thread_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"after_seq" bigint NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel" DROP CONSTRAINT "channel_kind_chk";--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "audience" text DEFAULT 'guest' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "refused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "card" text;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "replaces_id" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "via" text;--> statement-breakpoint
ALTER TABLE "channel_file_link" ADD CONSTRAINT "channel_file_link_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_file_link" ADD CONSTRAINT "channel_file_link_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_file_link" ADD CONSTRAINT "channel_file_link_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_link" ADD CONSTRAINT "channel_member_link_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_link" ADD CONSTRAINT "channel_member_link_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_link" ADD CONSTRAINT "channel_member_link_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_channel_thread_id_channel_thread_id_fk" FOREIGN KEY ("channel_thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_aris_thread_id_thread_id_fk" FOREIGN KEY ("aris_thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_member_run" ADD CONSTRAINT "channel_member_run_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_replaces_id_channel_message_id_fk" FOREIGN KEY ("replaces_id") REFERENCES "public"."channel_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_file_link_exp_idx" ON "channel_file_link" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "channel_member_link_user_idx" ON "channel_member_link" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "channel_member_run_open_idx" ON "channel_member_run" USING btree ("aris_thread_id") WHERE "channel_member_run"."done_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_member_link_user_uidx" ON "channel_member_link" USING btree ("channel_id","user_id");--> statement-breakpoint
ALTER TABLE "channel_file_link" ADD CONSTRAINT "channel_file_link_uses_chk" CHECK ("channel_file_link"."max_uses" in (3, 10) and "channel_file_link"."uses" >= 0 and "channel_file_link"."uses" <= "channel_file_link"."max_uses");--> statement-breakpoint
ALTER TABLE "channel_file_link" ADD CONSTRAINT "channel_file_link_exp_chk" CHECK ("channel_file_link"."expires_at" > "channel_file_link"."created_at");--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_audience_chk" CHECK ("channel"."audience" = 'guest' or ("channel"."audience" = 'member' and "channel"."kind" in ('slack','lark')));--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_kind_chk" CHECK ("channel"."kind" in ('telegram','zalo_personal','zalo_bot','slack','lark'));--> statement-breakpoint
-- NOT VALID rồi VALIDATE: không giữ khoá ACCESS EXCLUSIVE suốt lúc quét bảng message lớn.
ALTER TABLE "message" ADD CONSTRAINT "message_via_chk" CHECK ("message"."via" is null or "message"."via" in ('slack','lark')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "message" VALIDATE CONSTRAINT "message_via_chk";
--> statement-breakpoint
-- GĐ 6E1: aris_app đọc audience; người nối sửa (policy channel_update có sẵn lo phần "chỉ người nối"; CHECK lo phần "chỉ slack/lark").
GRANT SELECT (audience) ON channel TO aris_app;
--> statement-breakpoint
GRANT UPDATE (audience) ON channel TO aris_app;
--> statement-breakpoint
-- Tài khoản Slack/Lark đã gắn: người nối kênh đọc và gỡ; người được gắn đọc dòng của mình. Chèn/sửa: apps/channels (systemDb).
ALTER TABLE channel_member_link ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_member_link FROM aris_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON channel_member_link TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_member_link_read ON channel_member_link FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND (user_id = current_setting('app.user_id', true)
    OR channel_id IN (SELECT c.id FROM channel c WHERE c.owner_id = current_setting('app.user_id', true) AND c.space_id IN (SELECT aris_user_space_ids()))));
--> statement-breakpoint
CREATE POLICY channel_member_link_delete ON channel_member_link FOR DELETE
  USING (org_id = current_setting('app.org_id', true)
    AND channel_id IN (SELECT c.id FROM channel c WHERE c.owner_id = current_setting('app.user_id', true) AND c.space_id IN (SELECT aris_user_space_ids())));
--> statement-breakpoint
-- Link tệp tạm và lượt thành viên: chỉ apps/channels (systemDb). Bật RLS không policy = aris_app không thấy gì kể cả khi lỡ GRANT.
ALTER TABLE channel_file_link ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_file_link FROM aris_app;
--> statement-breakpoint
ALTER TABLE channel_member_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_member_run FROM aris_app;
--> statement-breakpoint
-- Review Task 1: chỉ quản trị công ty bật chế độ Thành viên (người nối không phải quản trị chỉ để được Khách).
DROP POLICY channel_update ON channel;
--> statement-breakpoint
CREATE POLICY channel_update ON channel FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND owner_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND owner_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND (default_bot_id IS NULL OR default_bot_id IN (SELECT b.id FROM bot b WHERE b.space_id = channel.space_id)));
--> statement-breakpoint
-- Chỉ chặn lúc CHUYỂN sang member (trigger thấy OLD; policy thì không): kênh đã ở member vẫn sửa được tên, bot mặc định… bởi người nối.
CREATE FUNCTION aris_channel_audience_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'aris_app' AND NEW.audience = 'member' AND OLD.audience IS DISTINCT FROM 'member' AND NOT aris_is_org_admin() THEN
    RAISE EXCEPTION 'Chỉ quản trị công ty mới bật được chế độ Thành viên' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER channel_audience_guard BEFORE UPDATE OF audience ON channel FOR EACH ROW EXECUTE FUNCTION aris_channel_audience_guard();
--> statement-breakpoint
-- card, replaces_id chỉ apps/channels ghi (systemDb): người trực chèn tin thì hai cột này phải trống.
DROP POLICY channel_message_insert ON channel_message;
--> statement-breakpoint
CREATE POLICY channel_message_insert ON channel_message FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids())
    AND direction = 'out' AND sender = 'staff' AND staff_id = current_setting('app.user_id', true) AND contact_id IS NULL
    AND thread_id IN (SELECT ct.id FROM channel_thread ct WHERE ct.channel_id = channel_message.channel_id)
    AND (file_id IS NULL OR file_id IN (SELECT f.id FROM file f JOIN channel c ON c.space_id = f.space_id WHERE c.id = channel_message.channel_id))
    AND card IS NULL AND replaces_id IS NULL);
--> statement-breakpoint
-- message.via: API chỉ đặt từ route nội bộ (tin tới từ Slack/Lark), contract gửi tin của web không có trường này.
DROP POLICY message_insert ON message;
--> statement-breakpoint
CREATE POLICY message_insert ON message FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
DROP POLICY message_update ON message;
--> statement-breakpoint
CREATE POLICY message_update ON message FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true)));
