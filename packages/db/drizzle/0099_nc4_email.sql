CREATE TABLE "channel_mail" (
	"message_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"rfc_id" text NOT NULL,
	"in_reply_to" text,
	"refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" text,
	"full_text" text,
	"reply_to" text,
	"from_addr" text NOT NULL,
	"to_addrs" text[] DEFAULT '{}'::text[] NOT NULL,
	"cc_addrs" text[] DEFAULT '{}'::text[] NOT NULL,
	"cc_only" boolean DEFAULT false NOT NULL,
	"folder" text NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_mail_folder_chk" CHECK ("channel_mail"."folder" in ('inbox','sent','outbox'))
);
--> statement-breakpoint
CREATE TABLE "channel_mail_cursor" (
	"channel_id" text NOT NULL,
	"folder" text NOT NULL,
	"uidvalidity" bigint NOT NULL,
	"last_uid" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_mail_cursor_channel_id_folder_pk" PRIMARY KEY("channel_id","folder"),
	CONSTRAINT "channel_mail_cursor_folder_chk" CHECK ("channel_mail_cursor"."folder" in ('inbox','sent'))
);
--> statement-breakpoint
ALTER TABLE "channel" DROP CONSTRAINT "channel_kind_chk";--> statement-breakpoint
ALTER TABLE "channel_handoff" DROP CONSTRAINT "channel_handoff_chk";--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "mail_aliases" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_mail" ADD CONSTRAINT "channel_mail_message_id_channel_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."channel_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mail" ADD CONSTRAINT "channel_mail_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mail" ADD CONSTRAINT "channel_mail_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mail" ADD CONSTRAINT "channel_mail_thread_id_channel_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mail_cursor" ADD CONSTRAINT "channel_mail_cursor_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_mail_rfc_uidx" ON "channel_mail" USING btree ("channel_id","rfc_id");--> statement-breakpoint
CREATE INDEX "channel_mail_thread_idx" ON "channel_mail" USING btree ("thread_id","created_at");--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_kind_chk" CHECK ("channel"."kind" in ('telegram','zalo_personal','zalo_bot','slack','lark','messenger','instagram','zalo_oa','web_widget','email'));--> statement-breakpoint
ALTER TABLE "channel_handoff" ADD CONSTRAINT "channel_handoff_chk" CHECK ("channel_handoff"."source" in ('bot','system') and "channel_handoff"."brief_state" in ('ready','pending','none')
    and "channel_handoff"."reason" in ('buying','angry','cant_do','sensitive','unknown','asked','keyword','error','stale','window','left','room_cap','after_hours','budget','cc_only','no_reply','mail_cap'));
--> statement-breakpoint
-- Cột kênh email mới: đọc cho người xem kênh; chữ ký và alias do người nối kênh sửa (policy channel_update đã giới hạn theo người nối).
GRANT SELECT (signature, mail_aliases) ON channel TO aris_app;
--> statement-breakpoint
GRANT UPDATE (signature, mail_aliases) ON channel TO aris_app;
--> statement-breakpoint
-- channel_mail: người trực chỉ ĐỌC (subject/full_text đã mã hoá). Ghi: apps/channels (systemDb).
ALTER TABLE channel_mail ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_mail FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON channel_mail TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_mail_read ON channel_mail FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
-- channel_mail_cursor: chỉ apps/channels (systemDb). Bật RLS không policy = aris_app không thấy gì kể cả khi lỡ GRANT.
ALTER TABLE channel_mail_cursor ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_mail_cursor FROM aris_app;
