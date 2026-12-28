CREATE TABLE "user_voice_pref" (
	"user_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"read_with" text DEFAULT 'bot' NOT NULL,
	"stt_with" text DEFAULT 'org' NOT NULL,
	"stt_lang" text DEFAULT 'vi-VN' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"data" text NOT NULL,
	"mime" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_credential" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"space_id" text,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text,
	"api_key" text NOT NULL,
	"key_hint" text DEFAULT '' NOT NULL,
	"can_speak" boolean DEFAULT true NOT NULL,
	"can_listen" boolean DEFAULT false NOT NULL,
	"voices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voices_at" timestamp with time zone,
	"last_check_at" timestamp with time zone,
	"last_check_ok" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_credential_kind_chk" CHECK ("voice_credential"."kind" in ('openai','elevenlabs','openai_compat','fpt'))
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "voice_credential_id" text;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "voice_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "voice_credential_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "voice_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "stt_credential_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "member_voice_keys" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "units" integer;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "unit" text;--> statement-breakpoint
ALTER TABLE "user_voice_pref" ADD CONSTRAINT "user_voice_pref_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_voice_pref" ADD CONSTRAINT "user_voice_pref_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_cache" ADD CONSTRAINT "voice_cache_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_credential" ADD CONSTRAINT "voice_credential_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_credential" ADD CONSTRAINT "voice_credential_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_credential" ADD CONSTRAINT "voice_credential_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_cache_created_idx" ON "voice_cache" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_voice_credential_id_voice_credential_id_fk" FOREIGN KEY ("voice_credential_id") REFERENCES "public"."voice_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_policy" ADD CONSTRAINT "org_policy_voice_credential_id_voice_credential_id_fk" FOREIGN KEY ("voice_credential_id") REFERENCES "public"."voice_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_policy" ADD CONSTRAINT "org_policy_stt_credential_id_voice_credential_id_fk" FOREIGN KEY ("stt_credential_id") REFERENCES "public"."voice_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Khoá giọng: như model_credential. Khoá riêng chỉ chủ space cá nhân đọc được; API kiểm quyền quản trị khi ghi khoá công ty.
ALTER TABLE voice_credential ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY voice_credential_org ON voice_credential USING (
  org_id = current_setting('app.org_id', true) AND (
    space_id IS NULL OR space_id IN (
      SELECT id FROM space WHERE owner_id = current_setting('app.user_id', true) AND is_personal
    )
  )
);
--> statement-breakpoint
-- Lựa chọn giọng: mỗi người chỉ thấy và sửa dòng của mình.
ALTER TABLE user_voice_pref ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_voice_pref_own ON user_voice_pref USING (
  org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true)
);
--> statement-breakpoint
-- Âm thanh lưu tạm: chỉ hệ thống.
ALTER TABLE voice_cache ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON voice_cache FROM aris_app;
