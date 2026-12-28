CREATE TABLE "bot_improvement" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"status" text DEFAULT 'analyzing' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"base_version" integer NOT NULL,
	"window_days" integer DEFAULT 30 NOT NULL,
	"inputs" text,
	"result" text,
	"selection" text,
	"note" text DEFAULT '' NOT NULL,
	"test_run_id" text,
	"applied_version" integer,
	"error" text,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_improvement_status_chk" CHECK ("bot_improvement"."status" in ('analyzing','ready','testing','tested','applied','discarded','failed','stale'))
);
--> statement-breakpoint
CREATE TABLE "bot_rating" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text,
	"message_id" text,
	"channel_message_id" text,
	"rater" text NOT NULL,
	"user_id" text,
	"value" smallint NOT NULL,
	"comment" text,
	"surface" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_rating_target_chk" CHECK (("bot_rating"."message_id" is null) <> ("bot_rating"."channel_message_id" is null)),
	CONSTRAINT "bot_rating_value_chk" CHECK ("bot_rating"."value" in (1, -1)),
	CONSTRAINT "bot_rating_surface_chk" CHECK ("bot_rating"."surface" in ('web','widget','telegram','slack','lark'))
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "review_cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bot_test_case" ADD COLUMN "rating_id" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "granted_scopes" text[];--> statement-breakpoint
ALTER TABLE "channel_message" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "bot_improvement" ADD CONSTRAINT "bot_improvement_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_improvement" ADD CONSTRAINT "bot_improvement_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_improvement" ADD CONSTRAINT "bot_improvement_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_improvement" ADD CONSTRAINT "bot_improvement_test_run_id_bot_test_run_id_fk" FOREIGN KEY ("test_run_id") REFERENCES "public"."bot_test_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_channel_message_id_channel_message_id_fk" FOREIGN KEY ("channel_message_id") REFERENCES "public"."channel_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_rating" ADD CONSTRAINT "bot_rating_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_improvement_open_uidx" ON "bot_improvement" USING btree ("bot_id") WHERE "bot_improvement"."status" in ('analyzing','ready','testing','tested');--> statement-breakpoint
CREATE INDEX "bot_improvement_bot_idx" ON "bot_improvement" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_rating_msg_uidx" ON "bot_rating" USING btree ("message_id","rater") WHERE "bot_rating"."message_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_rating_cmsg_uidx" ON "bot_rating" USING btree ("channel_message_id","rater") WHERE "bot_rating"."channel_message_id" is not null;--> statement-breakpoint
CREATE INDEX "bot_rating_bot_idx" ON "bot_rating" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_rating_org_idx" ON "bot_rating" USING btree ("org_id","created_at");--> statement-breakpoint
ALTER TABLE "bot_test_case" ADD CONSTRAINT "bot_test_case_rating_id_bot_rating_id_fk" FOREIGN KEY ("rating_id") REFERENCES "public"."bot_rating"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_test_case_rating_uidx" ON "bot_test_case" USING btree ("rating_id") WHERE "bot_test_case"."rating_id" is not null;--> statement-breakpoint
CREATE INDEX "bot_version_bot_created_idx" ON "bot_version" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "channel_message_run_idx" ON "channel_message" USING btree ("run_id") WHERE "channel_message"."run_id" is not null;--> statement-breakpoint
ALTER TABLE bot_rating ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- NC20: thành viên space đọc được dòng (nhận xét là ciphertext, API mới giải mã cho người có quyền §5.1); aris_app chỉ ghi dòng của chính mình.
CREATE POLICY bot_rating_read ON bot_rating FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));--> statement-breakpoint
CREATE POLICY bot_rating_write ON bot_rating FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true));--> statement-breakpoint
CREATE POLICY bot_rating_update ON bot_rating FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true));--> statement-breakpoint
CREATE POLICY bot_rating_delete ON bot_rating FOR DELETE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true));--> statement-breakpoint
ALTER TABLE bot_improvement ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- NC20: chỉ API/runtime (systemDb) ghi phiên cải thiện.
CREATE POLICY bot_improvement_read ON bot_improvement FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON bot_improvement FROM aris_app;--> statement-breakpoint
GRANT SELECT (granted_scopes) ON channel TO aris_app;
