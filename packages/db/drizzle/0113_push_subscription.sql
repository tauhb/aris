CREATE TABLE "push_subscription" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"endpoint_hash" text NOT NULL,
	"endpoint_enc" text NOT NULL,
	"keys_enc" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_ok_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscription_endpoint_uidx" ON "push_subscription" USING btree ("endpoint_hash");--> statement-breakpoint
CREATE INDEX "push_subscription_user_idx" ON "push_subscription" USING btree ("user_id","created_at");
--> statement-breakpoint
-- Người dùng chỉ đọc được thiết bị của mình; đăng ký, chuyển chủ và gỡ đi qua API bằng kết nối hệ thống.
ALTER TABLE push_subscription ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON push_subscription FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON push_subscription TO aris_app;
--> statement-breakpoint
CREATE POLICY push_subscription_read ON push_subscription FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
