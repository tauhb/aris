CREATE TABLE "app_page_workflow" (
	"page_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"key" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"added_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_page_workflow_page_id_workflow_id_pk" PRIMARY KEY("page_id","workflow_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_mail_cursor" (
	"workflow_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"last_scan_at" timestamp with time zone,
	"error" text,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"error_notified" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_mail_seen" (
	"workflow_id" text NOT NULL,
	"message_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_mail_seen_workflow_id_message_id_pk" PRIMARY KEY("workflow_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_mail_sent" (
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"message_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_mail_sent_org_id_connection_id_message_id_pk" PRIMARY KEY("org_id","connection_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_user_consent" (
	"workflow_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"items" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_user_consent_workflow_id_user_id_pk" PRIMARY KEY("workflow_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "data_table_event" ADD COLUMN "changed" text[];--> statement-breakpoint
ALTER TABLE "data_table_event" ADD COLUMN "before" text;--> statement-breakpoint
ALTER TABLE "data_table_event" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow" ADD COLUMN "callers" jsonb DEFAULT '{"workflows":true,"bots":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow" ADD COLUMN "app_output" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app_page_workflow" ADD CONSTRAINT "app_page_workflow_page_id_app_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."app_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_page_workflow" ADD CONSTRAINT "app_page_workflow_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_page_workflow" ADD CONSTRAINT "app_page_workflow_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_page_workflow" ADD CONSTRAINT "app_page_workflow_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_cursor" ADD CONSTRAINT "workflow_mail_cursor_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_cursor" ADD CONSTRAINT "workflow_mail_cursor_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_seen" ADD CONSTRAINT "workflow_mail_seen_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_seen" ADD CONSTRAINT "workflow_mail_seen_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_sent" ADD CONSTRAINT "workflow_mail_sent_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_mail_sent" ADD CONSTRAINT "workflow_mail_sent_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_user_consent" ADD CONSTRAINT "workflow_user_consent_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_user_consent" ADD CONSTRAINT "workflow_user_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_user_consent" ADD CONSTRAINT "workflow_user_consent_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_page_workflow_key_uidx" ON "app_page_workflow" USING btree ("page_id","key");--> statement-breakpoint
CREATE INDEX "app_page_workflow_wf_idx" ON "app_page_workflow" USING btree ("workflow_id");--> statement-breakpoint
CREATE INDEX "workflow_mail_seen_at_idx" ON "workflow_mail_seen" USING btree ("seen_at");--> statement-breakpoint
CREATE INDEX "workflow_mail_sent_thread_idx" ON "workflow_mail_sent" USING btree ("org_id","connection_id","thread_id");--> statement-breakpoint
CREATE INDEX "workflow_mail_sent_run_idx" ON "workflow_mail_sent" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "data_table_event_updated_uq" ON "data_table_event" USING btree ("table_id","row_id") WHERE "data_table_event"."kind" = 'row_updated' and "data_table_event"."dispatched_at" is null;--> statement-breakpoint
ALTER TABLE "data_table_event" ADD CONSTRAINT "data_table_event_kind_chk" CHECK ("data_table_event"."kind" in ('row_created','row_updated'));
--> statement-breakpoint
CREATE INDEX "routine_table_row_idx" ON "routine" USING btree (("trigger"->>'tableId')) WHERE "routine"."trigger"->>'kind' = 'table_row' and "routine"."enabled" and "routine"."archived_at" is null;--> statement-breakpoint
-- NC25b, RLS viết tay. Workflow có sẵn nhận callers/app_output từ DEFAULT của cột (callers = {workflows: true, bots: []}).
ALTER TABLE app_page_workflow ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY app_page_workflow_read ON app_page_workflow FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON app_page_workflow FROM aris_app;
--> statement-breakpoint
ALTER TABLE workflow_user_consent ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_user_consent_own ON workflow_user_consent USING (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND EXISTS (SELECT 1 FROM workflow w WHERE w.id = workflow_id AND w.org_id = workflow_user_consent.org_id AND w.space_id = workflow_user_consent.space_id)) WITH CHECK (org_id = current_setting('app.org_id', true) AND user_id = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND EXISTS (SELECT 1 FROM workflow w WHERE w.id = workflow_id AND w.org_id = workflow_user_consent.org_id AND w.space_id = workflow_user_consent.space_id));
--> statement-breakpoint
ALTER TABLE workflow_mail_cursor ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON workflow_mail_cursor FROM aris_app;
--> statement-breakpoint
ALTER TABLE workflow_mail_seen ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON workflow_mail_seen FROM aris_app;
--> statement-breakpoint
ALTER TABLE workflow_mail_sent ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON workflow_mail_sent FROM aris_app;
--> statement-breakpoint
-- Gỡ bot khỏi callers.bots của mọi workflow (jsonb không có khoá ngoại). Dùng chung cho trigger (xoá thật, cascade) và purgeBot (xoá mềm).
-- SECURITY DEFINER: người xoá có thể không thấy workflow ở space khác.
CREATE OR REPLACE FUNCTION aris_drop_bot_from_callers(bot_id text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE workflow SET callers = jsonb_set(callers, '{bots}', COALESCE((SELECT jsonb_agg(b) FROM jsonb_array_elements(callers->'bots') b WHERE b->>'botId' <> bot_id), '[]'::jsonb))
  WHERE callers->'bots' @> jsonb_build_array(jsonb_build_object('botId', bot_id))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_drop_bot_from_callers(text) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_bot_drop_callers() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM aris_drop_bot_from_callers(OLD.id);
  RETURN OLD;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_bot_drop_callers() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bot_drop_callers AFTER DELETE ON bot FOR EACH ROW EXECUTE FUNCTION aris_bot_drop_callers();
--> statement-breakpoint
-- NC25b Task 2: sửa dòng dưới withTenant (API, người sửa tay) gộp vào sự kiện row_updated chưa giao của dòng đó. Runtime (bot, workflow) ghi bằng
-- vai chủ bảng nên không qua RLS. aris_app chỉ được: đổi changed/before và đặt origin_routine_id về null (nguồn khác nhau khi gộp) trên sự kiện
-- sửa chưa giao trong space mình; không đụng chain, due_at, dispatched_at, kind. Chèn: không nguồn, chưa giao; row_updated không chuỗi, hạn gần.
-- row_created dưới aris_app vẫn được mang chuỗi (hợp đồng NC25a của createRows, test workflows-nc25a giữ nguyên): chuỗi chỉ làm sự kiện sâu hơn,
-- tức bị chặn sớm hơn, không giúp vượt chặn vòng.
GRANT UPDATE (changed, before, origin_routine_id) ON data_table_event TO aris_app;
--> statement-breakpoint
CREATE POLICY data_table_event_merge ON data_table_event FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND kind = 'row_updated' AND dispatched_at IS NULL) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND kind = 'row_updated' AND dispatched_at IS NULL AND origin_routine_id IS NULL);
--> statement-breakpoint
DROP POLICY data_table_event_insert ON data_table_event;
--> statement-breakpoint
-- table_id phải thuộc đúng space_id của dòng sự kiện (không chèn sự kiện cho bảng space khác).
-- Hạn row_updated: now + 10 giây theo đồng hồ máy chủ ứng dụng; nới 1 phút cho lệch đồng hồ giữa máy ứng dụng và Postgres.
CREATE POLICY data_table_event_insert ON data_table_event FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND EXISTS (SELECT 1 FROM data_table dt WHERE dt.id = table_id AND dt.org_id = data_table_event.org_id AND dt.space_id = data_table_event.space_id) AND origin_routine_id IS NULL AND dispatched_at IS NULL AND ((kind = 'row_created' AND due_at IS NULL) OR (kind = 'row_updated' AND chain IS NULL AND due_at <= now() + interval '1 minute')));
