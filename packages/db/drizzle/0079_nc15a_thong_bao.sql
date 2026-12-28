CREATE TABLE "notification" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_delivery" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"notification_id" text NOT NULL,
	"channel" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"digest" boolean DEFAULT false NOT NULL,
	"error" text,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_pref" (
	"org_id" text NOT NULL,
	"user_id" text,
	"type" text NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "timezone" text DEFAULT 'Asia/Ho_Chi_Minh' NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "digest_hour" integer DEFAULT 8 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_notification_id_notification_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notification"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_pref" ADD CONSTRAINT "notification_pref_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_pref" ADD CONSTRAINT "notification_pref_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_dedupe_uidx" ON "notification" USING btree ("org_id","user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notification_user_time_idx" ON "notification" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_open_critical_idx" ON "notification" USING btree ("user_id") WHERE "notification"."resolved_at" is null and "notification"."severity" = 'critical';--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_uidx" ON "notification_delivery" USING btree ("notification_id","channel");--> statement-breakpoint
CREATE INDEX "notification_delivery_due_idx" ON "notification_delivery" USING btree ("state","next_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_pref_uidx" ON "notification_pref" USING btree ("org_id",coalesce("user_id", ''),"type","channel");
--> statement-breakpoint
-- Quyền mặc định của schema cấp đủ SELECT/INSERT/UPDATE/DELETE cho aris_app: thu lại rồi cấp đúng phần cần.
REVOKE ALL ON notification FROM aris_app;
--> statement-breakpoint
REVOKE ALL ON notification_delivery FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON notification TO aris_app;
--> statement-breakpoint
GRANT UPDATE (read_at) ON notification TO aris_app;
--> statement-breakpoint
ALTER TABLE notification ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notification_own ON notification
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
ALTER TABLE notification_delivery ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_pref TO aris_app;
--> statement-breakpoint
ALTER TABLE notification_pref ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notification_pref_read ON notification_pref FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND (user_id IS NULL OR user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
CREATE POLICY notification_pref_write ON notification_pref FOR INSERT
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
CREATE POLICY notification_pref_update ON notification_pref FOR UPDATE
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
CREATE POLICY notification_pref_delete ON notification_pref FOR DELETE
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
