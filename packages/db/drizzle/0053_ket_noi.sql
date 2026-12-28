CREATE TABLE "bot_connection" (
	"bot_id" text NOT NULL,
	"connector_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connection" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"connector_id" text NOT NULL,
	"user_id" text NOT NULL,
	"account_label" text DEFAULT '' NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"expires_at" timestamp with time zone,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"tools_cache" jsonb,
	"tools_fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_status_chk" CHECK ("connection"."status" in ('ok','needs_reauth','revoked'))
);
--> statement-breakpoint
CREATE TABLE "connector" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"url" text,
	"oauth" jsonb,
	"owner_user_id" text,
	"composio_app" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "connector_kind_chk" CHECK ("connector"."kind" in ('google_gmail','google_calendar','composio_app','mcp'))
);
--> statement-breakpoint
CREATE TABLE "oauth_state" (
	"state" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"connector_id" text NOT NULL,
	"code_verifier" text NOT NULL,
	"redirect_after" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "composio_key" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "google_client_id" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "google_client_secret" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "allow_member_mcp" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "tools_ok" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "started_by" text;--> statement-breakpoint
ALTER TABLE "bot_connection" ADD CONSTRAINT "bot_connection_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_connection" ADD CONSTRAINT "bot_connection_connector_id_connector_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connector"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_connection" ADD CONSTRAINT "bot_connection_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_connector_id_connector_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connector"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_connector_id_connector_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connector"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_connection_bot_connector_uidx" ON "bot_connection" USING btree ("bot_id","connector_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_connector_user_uidx" ON "connection" USING btree ("connector_id","user_id");--> statement-breakpoint
CREATE INDEX "connector_org_idx" ON "connector" USING btree ("org_id");--> statement-breakpoint
-- aris_app đã được cấp mặc định trên bảng mới (0001); thu hẹp theo từng bảng.
ALTER TABLE connector ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE connection ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE bot_connection ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE oauth_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- connector: đọc theo công ty; nguồn thành viên tự thêm chỉ chủ nguồn thấy. Không có policy ghi: api ghi bằng systemDb sau khi kiểm quyền.
CREATE POLICY connector_read ON connector FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND (owner_user_id IS NULL OR owner_user_id = current_setting('app.user_id', true)));
--> statement-breakpoint
-- connection: chỉ người sở hữu; quản trị cũng không đọc được token của người khác.
CREATE POLICY connection_own ON connection
  USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true));
--> statement-breakpoint
-- bot_connection: đọc đi theo RLS của bot; ghi bằng systemDb.
CREATE POLICY bot_connection_read ON bot_connection FOR SELECT
  USING (bot_id IN (SELECT id FROM bot));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON connector FROM aris_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON bot_connection FROM aris_app;
--> statement-breakpoint
-- oauth_state: chỉ systemDb (chủ bảng); không cấp cho aris_app.
REVOKE ALL ON oauth_state FROM aris_app;
