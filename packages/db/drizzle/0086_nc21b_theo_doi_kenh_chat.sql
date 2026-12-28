CREATE TABLE "channel_link_code" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_link_fail" (
	"channel_id" text NOT NULL,
	"external_user_id" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "channel_link_fail_channel_id_external_user_id_pk" PRIMARY KEY("channel_id","external_user_id")
);
--> statement-breakpoint
CREATE TABLE "watch_item" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"routine_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "watch_item_state_chk" CHECK ("watch_item"."state" in ('open','done'))
);
--> statement-breakpoint
ALTER TABLE "routine" ADD COLUMN "kind" text DEFAULT 'routine' NOT NULL;--> statement-breakpoint
ALTER TABLE "routine" ADD COLUMN "max_turns" integer;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "max_model_calls" integer;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "model_calls" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_link_code" ADD CONSTRAINT "channel_link_code_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_code" ADD CONSTRAINT "channel_link_code_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_code" ADD CONSTRAINT "channel_link_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_link_fail" ADD CONSTRAINT "channel_link_fail_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_item" ADD CONSTRAINT "watch_item_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_item" ADD CONSTRAINT "watch_item_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_item" ADD CONSTRAINT "watch_item_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_item" ADD CONSTRAINT "watch_item_routine_id_routine_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routine"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_item" ADD CONSTRAINT "watch_item_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_link_code_user_uidx" ON "channel_link_code" USING btree ("channel_id","user_id");--> statement-breakpoint
CREATE INDEX "channel_link_code_hash_idx" ON "channel_link_code" USING btree ("channel_id","code_hash");--> statement-breakpoint
CREATE INDEX "watch_item_user_idx" ON "watch_item" USING btree ("user_id","state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "watch_item_dedupe_uidx" ON "watch_item" USING btree ("user_id","dedupe_key");--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_kind_chk" CHECK ("routine"."kind" in ('routine','watch_account'));--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_max_turns_chk" CHECK ("routine"."max_turns" is null or "routine"."max_turns" between 1 and 10);
--> statement-breakpoint
-- NC21b: kênh Thành viên mở cho Telegram, Zalo bot, Zalo cá nhân (drizzle-kit không sinh thay đổi CHECK).
ALTER TABLE "channel" DROP CONSTRAINT "channel_audience_chk";
--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_audience_chk" CHECK ("channel"."audience" = 'guest' or ("channel"."audience" = 'member' and "channel"."kind" in ('slack','lark','telegram','zalo_bot','zalo_personal')));
--> statement-breakpoint
-- NC21b: tin của người dùng đến từ Telegram/Zalo (chế độ Thành viên) cũng ghi nơi gửi.
ALTER TABLE "message" DROP CONSTRAINT "message_via_chk";
--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_via_chk" CHECK ("message"."via" is null or "message"."via" in ('slack','lark','telegram','zalo_bot','zalo_personal'));
--> statement-breakpoint
-- NC21b: quyền mặc định cấp đủ 4 quyền cho aris_app; thu lại rồi cấp đúng phần cần. Runtime/kênh ghi bằng owner.
REVOKE ALL ON "watch_item" FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON "watch_item" TO aris_app;
--> statement-breakpoint
GRANT UPDATE ("state", "done_at") ON "watch_item" TO aris_app;
--> statement-breakpoint
ALTER TABLE "watch_item" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "watch_item_own" ON "watch_item" FOR ALL TO aris_app
  USING ("org_id" = current_setting('app.org_id', true) AND "user_id" = current_setting('app.user_id', true))
  WITH CHECK ("org_id" = current_setting('app.org_id', true) AND "user_id" = current_setting('app.user_id', true));
--> statement-breakpoint
REVOKE ALL ON "channel_link_code" FROM aris_app;
--> statement-breakpoint
REVOKE ALL ON "channel_link_fail" FROM aris_app;
