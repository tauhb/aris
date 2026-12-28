CREATE TABLE "assistant_suggestion" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"title" text NOT NULL,
	"draft" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"dismiss_reason" text,
	"night" date NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "assistant_suggestion_state_chk" CHECK ("assistant_suggestion"."state" in ('open','accepted','dismissed','expired'))
);
--> statement-breakpoint
CREATE TABLE "daily_report" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_report_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "proactive_night" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"night" date NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proactive_night_user_id_night_pk" PRIMARY KEY("user_id","night"),
	CONSTRAINT "proactive_night_state_chk" CHECK ("proactive_night"."state" in ('running','done','skipped_budget','failed'))
);
--> statement-breakpoint
CREATE TABLE "proactive_pref" (
	"user_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"enabled" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "open_work" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "proactive_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "proactive_verifier_model" text;--> statement-breakpoint
ALTER TABLE "assistant_suggestion" ADD CONSTRAINT "assistant_suggestion_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_suggestion" ADD CONSTRAINT "assistant_suggestion_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_suggestion" ADD CONSTRAINT "assistant_suggestion_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_suggestion" ADD CONSTRAINT "assistant_suggestion_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_report" ADD CONSTRAINT "daily_report_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_report" ADD CONSTRAINT "daily_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proactive_night" ADD CONSTRAINT "proactive_night_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proactive_night" ADD CONSTRAINT "proactive_night_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proactive_pref" ADD CONSTRAINT "proactive_pref_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proactive_pref" ADD CONSTRAINT "proactive_pref_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_suggestion_user_idx" ON "assistant_suggestion" USING btree ("user_id","state","night");--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "open_work_user_idx" ON "open_work" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "run_user_time_idx" ON "run" USING btree ("user_id","created_at");
--> statement-breakpoint
-- NC21a: quyền mặc định cấp đủ 4 quyền cho aris_app; thu lại rồi cấp đúng phần cần. Runtime ghi bằng owner.
REVOKE ALL ON assistant_suggestion FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON assistant_suggestion TO aris_app;
--> statement-breakpoint
GRANT UPDATE (state, dismiss_reason, decided_at) ON assistant_suggestion TO aris_app;
--> statement-breakpoint
ALTER TABLE assistant_suggestion ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY assistant_suggestion_own ON assistant_suggestion
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
REVOKE ALL ON daily_report FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON daily_report TO aris_app;
--> statement-breakpoint
ALTER TABLE daily_report ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY daily_report_own ON daily_report
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
REVOKE ALL ON proactive_night FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON proactive_night TO aris_app;
--> statement-breakpoint
ALTER TABLE proactive_night ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY proactive_night_own ON proactive_night
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
ALTER TABLE proactive_pref ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY proactive_pref_own ON proactive_pref
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
