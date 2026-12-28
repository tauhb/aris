CREATE TABLE "secret_access" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"secret_id" text NOT NULL,
	"user_id" text NOT NULL,
	"action" text DEFAULT 'reveal' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "kind" text DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "origins" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "header_name" text;--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "env_name" text;--> statement-breakpoint
ALTER TABLE "secret" ADD COLUMN "fields" text;--> statement-breakpoint
ALTER TABLE "secret_access" ADD CONSTRAINT "secret_access_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_access" ADD CONSTRAINT "secret_access_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_access" ADD CONSTRAINT "secret_access_secret_id_secret_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."secret"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_access" ADD CONSTRAINT "secret_access_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret" ADD CONSTRAINT "secret_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON secret_access TO aris_app;
--> statement-breakpoint
ALTER TABLE secret_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY secret_access_tenant ON secret_access USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
