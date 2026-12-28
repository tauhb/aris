CREATE TABLE "bot_module" (
	"bot_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"module_key" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_module_bot_id_module_key_pk" PRIMARY KEY("bot_id","module_key")
);
--> statement-breakpoint
ALTER TABLE "bot_module" ADD CONSTRAINT "bot_module_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_module" ADD CONSTRAINT "bot_module_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Lớp Module: thành viên đọc dòng của bot trong space mình; chỉ systemDb ghi (API kiểm quyền chủ bot hay admin).
ALTER TABLE bot_module ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_module_read ON bot_module FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
GRANT SELECT ON bot_module TO aris_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON bot_module FROM aris_app;
