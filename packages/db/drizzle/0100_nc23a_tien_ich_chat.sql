CREATE TABLE "thread_share" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"key" text NOT NULL,
	"created_by" text NOT NULL,
	"scope" text NOT NULL,
	"from_seq" bigint NOT NULL,
	"to_seq" bigint NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_share_key_unique" UNIQUE("key"),
	CONSTRAINT "thread_share_scope_chk" CHECK ("thread_share"."scope" in ('session','all')),
	CONSTRAINT "thread_share_seq_chk" CHECK ("thread_share"."from_seq" <= "thread_share"."to_seq")
);
--> statement-breakpoint
ALTER TABLE "chat_session" DROP CONSTRAINT "chat_session_reason_chk";--> statement-breakpoint
ALTER TABLE "chat_session" ADD COLUMN "fork_message_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "chat_suggest" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "chat_share" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_share" ADD CONSTRAINT "thread_share_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_share" ADD CONSTRAINT "thread_share_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_share" ADD CONSTRAINT "thread_share_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "thread_share_thread_idx" ON "thread_share" USING btree ("thread_id");--> statement-breakpoint
ALTER TABLE "chat_session" ADD CONSTRAINT "chat_session_reason_chk" CHECK ("chat_session"."reason" in ('first','user','idle','full','route','fork'));--> statement-breakpoint
-- Link chia sẻ hội thoại: chỉ người tạo thấy và sửa trong space của mình. Trang công khai đọc theo key bằng systemDb (chủ DB, bỏ qua RLS).
ALTER TABLE thread_share ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY thread_share_own ON thread_share
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND created_by = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND created_by = current_setting('app.user_id', true)
    AND EXISTS (SELECT 1 FROM thread t WHERE t.id = thread_id AND t.org_id = thread_share.org_id AND t.space_id = thread_share.space_id
      AND t.user_id = current_setting('app.user_id', true) AND t.kind = 'bot'));
--> statement-breakpoint
-- Role app chỉ được thu hồi (revoked_at); view_count do openShare tăng qua systemDb (chủ DB).
REVOKE UPDATE ON thread_share FROM aris_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON thread_share TO aris_app;
