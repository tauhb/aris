CREATE TABLE "channel_handoff" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"reason" text NOT NULL,
	"source" text NOT NULL,
	"summary" text,
	"suggested_reply" text,
	"brief_state" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reminded_at" timestamp with time zone,
	"remind_stage" integer DEFAULT 0 NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "channel_handoff_chk" CHECK ("channel_handoff"."source" in ('bot','system') and "channel_handoff"."brief_state" in ('ready','pending','none')
    and "channel_handoff"."reason" in ('buying','angry','cant_do','sensitive','unknown','asked','keyword','error','stale','window','left','room_cap','after_hours'))
);
--> statement-breakpoint
CREATE TABLE "org_feature" (
	"org_id" text NOT NULL,
	"key" text NOT NULL,
	"enabled" boolean NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_feature_org_id_key_pk" PRIMARY KEY("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "hours_from" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "hours_to" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "after_hours" text DEFAULT 'reply' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "after_hours_text" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "remind_min" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "yield_min" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "batch_sec" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "voice_listen" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "voice_state" text;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "voice_sec" integer;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "transcript" text;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD COLUMN "after_hours_day" text;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD COLUMN "staff_typing_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_thread" ADD COLUMN "turn_first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_handoff" ADD CONSTRAINT "channel_handoff_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_handoff" ADD CONSTRAINT "channel_handoff_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_handoff" ADD CONSTRAINT "channel_handoff_thread_id_channel_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_handoff" ADD CONSTRAINT "channel_handoff_answered_by_user_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_feature" ADD CONSTRAINT "org_feature_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_handoff_open_uidx" ON "channel_handoff" USING btree ("thread_id") WHERE "channel_handoff"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "channel_handoff_remind_idx" ON "channel_handoff" USING btree ("created_at") WHERE "channel_handoff"."closed_at" is null and "channel_handoff"."answered_at" is null;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_care_chk" CHECK ("channel"."after_hours" in ('reply','rest') and "channel"."remind_min" between 0 and 240 and "channel"."yield_min" between 1 and 120 and "channel"."batch_sec" between 0 and 30
    and ("channel"."hours_from" is null or "channel"."hours_from" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and ("channel"."hours_to" is null or "channel"."hours_to" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'));--> statement-breakpoint
ALTER TABLE "channel_message" ADD CONSTRAINT "channel_message_voice_chk" CHECK ("channel_message"."voice_state" is null or "channel_message"."voice_state" in ('pending','done','failed'));
--> statement-breakpoint
-- NC4: cài đặt kênh mới đọc và sửa được như cài đặt kênh cũ (chỉ người nối sửa, theo policy channel_update).
GRANT SELECT (hours_from, hours_to, after_hours, after_hours_text, remind_min, yield_min, batch_sec, voice_listen) ON channel TO aris_app;
--> statement-breakpoint
GRANT UPDATE (hours_from, hours_to, after_hours, after_hours_text, remind_min, yield_min, batch_sec, voice_listen) ON channel TO aris_app;
--> statement-breakpoint
-- NC4: người trực gửi nhịp "đang soạn".
GRANT UPDATE (staff_typing_until) ON channel_thread TO aris_app;
--> statement-breakpoint
-- Lần chuyển người: người nối và người trực đọc; chỉ apps/channels (systemDb) ghi.
ALTER TABLE channel_handoff ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON channel_handoff FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON channel_handoff TO aris_app;
--> statement-breakpoint
CREATE POLICY channel_handoff_read ON channel_handoff FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND channel_id IN (SELECT aris_channel_ids()));
--> statement-breakpoint
-- Tính năng theo công ty: thành viên đọc trạng thái; chỉ admin RPC (systemDb) ghi.
ALTER TABLE org_feature ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON org_feature FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON org_feature TO aris_app;
--> statement-breakpoint
CREATE POLICY org_feature_read ON org_feature FOR SELECT USING (org_id = current_setting('app.org_id', true));
