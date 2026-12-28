CREATE TABLE "channel_oauth" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"state_hash" text NOT NULL,
	"provider" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text,
	"channel_id" text,
	"code_verifier" text,
	"pages" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_oauth_provider_chk" CHECK ("channel_oauth"."provider" in ('meta','zalo'))
);
--> statement-breakpoint
ALTER TABLE "channel" DROP CONSTRAINT "channel_kind_chk";--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "refresh_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "refresh_noticed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "last_inbound_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "free_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "avatar_file_id" text;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "profile_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "paid_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_oauth" ADD CONSTRAINT "channel_oauth_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_oauth" ADD CONSTRAINT "channel_oauth_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_oauth" ADD CONSTRAINT "channel_oauth_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_oauth" ADD CONSTRAINT "channel_oauth_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_oauth" ADD CONSTRAINT "channel_oauth_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_oauth_state_uidx" ON "channel_oauth" USING btree ("state_hash");--> statement-breakpoint
CREATE INDEX "channel_oauth_exp_idx" ON "channel_oauth" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "channel_contact" ADD CONSTRAINT "channel_contact_avatar_file_id_file_id_fk" FOREIGN KEY ("avatar_file_id") REFERENCES "public"."file"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_kind_chk" CHECK ("channel"."kind" in ('telegram','zalo_personal','zalo_bot','slack','lark','messenger','instagram','zalo_oa'));--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_ref_chk" CHECK ("channel"."kind" not in ('messenger','instagram','zalo_oa') or "channel"."external_ref" is not null);--> statement-breakpoint
-- GĐ 6E2: thư mục tệp khách gửi (ảnh khách, ảnh đại diện). Không bao giờ gửi ra kênh (files.ts allowed chỉ nhận cho-khach / tệp bot tạo).
ALTER TABLE "file" DROP CONSTRAINT "file_folder_chk";
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_folder_chk" CHECK ("file"."folder" IS NULL OR "file"."folder" IN ('cho-khach', 'tu-khach'));
--> statement-breakpoint
-- Hạn mã Zalo hiện ở chi tiết kênh: aris_app chỉ đọc. refresh_noticed_at không GRANT (chỉ apps/channels).
GRANT SELECT (refresh_expires_at) ON channel TO aris_app;
--> statement-breakpoint
-- channel_contact, channel_message: SELECT cấp bảng có sẵn từ 0061 nên cột mới đọc được; UPDATE chỉ các cột đã GRANT (state; text, draft) nên free_sent, last_inbound_at, paid_ok không sửa được qua API.
-- Lượt nối bằng đăng nhập: chỉ apps/channels (systemDb). Bật RLS không policy = aris_app không thấy gì kể cả khi lỡ GRANT.
ALTER TABLE channel_oauth ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON channel_oauth FROM aris_app;
