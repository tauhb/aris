CREATE TABLE "data_table" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"columns" jsonb NOT NULL,
	"schema_rev" integer DEFAULT 1 NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_by_bot" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_table_event" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"table_id" text NOT NULL,
	"row_id" text NOT NULL,
	"kind" text NOT NULL,
	"origin_routine_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "data_table_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"table_id" text NOT NULL,
	"row_id" text,
	"op" text NOT NULL,
	"actor" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_table_history_op_chk" CHECK ("data_table_history"."op" in ('create','update','delete','schema','import'))
);
--> statement-breakpoint
CREATE TABLE "data_table_row" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"table_id" text NOT NULL,
	"values" jsonb NOT NULL,
	"position" double precision NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"origin_routine_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_table_view" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"table_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_table_view_kind_chk" CHECK ("data_table_view"."kind" in ('grid','kanban'))
);
--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "bot_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app_version" ADD COLUMN "bindings" jsonb;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "table_id" text;--> statement-breakpoint
ALTER TABLE "data_table" ADD CONSTRAINT "data_table_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table" ADD CONSTRAINT "data_table_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table" ADD CONSTRAINT "data_table_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table" ADD CONSTRAINT "data_table_created_by_bot_bot_id_fk" FOREIGN KEY ("created_by_bot") REFERENCES "public"."bot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_event" ADD CONSTRAINT "data_table_event_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_history" ADD CONSTRAINT "data_table_history_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_row" ADD CONSTRAINT "data_table_row_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_row" ADD CONSTRAINT "data_table_row_table_id_data_table_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."data_table"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_view" ADD CONSTRAINT "data_table_view_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_table_view" ADD CONSTRAINT "data_table_view_table_id_data_table_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."data_table"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "data_table_name_uidx" ON "data_table" USING btree ("space_id",lower("name")) WHERE "data_table"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "data_table_space_idx" ON "data_table" USING btree ("space_id","updated_at");--> statement-breakpoint
CREATE INDEX "data_table_event_pending_idx" ON "data_table_event" USING btree ("created_at") WHERE "data_table_event"."dispatched_at" is null;--> statement-breakpoint
CREATE INDEX "data_table_history_row_idx" ON "data_table_history" USING btree ("table_id","row_id","at");--> statement-breakpoint
CREATE INDEX "data_table_history_table_idx" ON "data_table_history" USING btree ("table_id","at");--> statement-breakpoint
CREATE INDEX "data_table_row_pos_idx" ON "data_table_row" USING btree ("table_id","position");--> statement-breakpoint
CREATE INDEX "data_table_row_created_idx" ON "data_table_row" USING btree ("table_id","created_at");--> statement-breakpoint
CREATE INDEX "data_table_row_updated_idx" ON "data_table_row" USING btree ("table_id","updated_at");--> statement-breakpoint
CREATE INDEX "data_table_row_values_gin" ON "data_table_row" USING gin ("values" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX "data_table_view_table_idx" ON "data_table_view" USING btree ("table_id","position");--> statement-breakpoint
CREATE INDEX "file_table_idx" ON "file" USING btree ("table_id") WHERE "file"."table_id" is not null;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_table_id_data_table_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."data_table"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_owner_chk" CHECK ("file"."bot_id" is not null or coalesce("file"."folder", '') = 'bang');
--> statement-breakpoint
-- NC18: thêm thư mục 'bang' cho tệp trong ô bảng (ràng buộc này viết tay từ 0061, không nằm trong schema drizzle).
ALTER TABLE "file" DROP CONSTRAINT "file_folder_chk";--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_folder_chk" CHECK ("file"."folder" IS NULL OR "file"."folder" IN ('cho-khach', 'tu-khach', 'trang-app', 'bang'));
--> statement-breakpoint
ALTER TABLE data_table ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- NC18: mọi thành viên space đọc và ghi bảng; chỉ người tạo hoặc quản trị space xoá hẳn.
CREATE POLICY data_table_read ON data_table FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY data_table_insert ON data_table FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY data_table_update ON data_table FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY data_table_delete ON data_table FOR DELETE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND (created_by = current_setting('app.user_id', true) OR EXISTS (SELECT 1 FROM space_member m WHERE m.space_id = data_table.space_id AND m.user_id = current_setting('app.user_id', true) AND m.role IN ('owner','admin'))));
--> statement-breakpoint
ALTER TABLE data_table_row ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY data_table_row_all ON data_table_row USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE data_table_view ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY data_table_view_all ON data_table_view USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE data_table_history ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY data_table_history_read ON data_table_history FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY data_table_history_insert ON data_table_history FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE UPDATE, DELETE ON data_table_history FROM aris_app;
--> statement-breakpoint
ALTER TABLE data_table_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY data_table_event_read ON data_table_event FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY data_table_event_insert ON data_table_event FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE UPDATE, DELETE ON data_table_event FROM aris_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE data_table_history_id_seq, data_table_event_id_seq TO aris_app;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_unaccent(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(translate(normalize(t, NFC), 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
                          'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD'))
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_unaccent(text) TO aris_app;
