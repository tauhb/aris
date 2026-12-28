CREATE TABLE "issue_work" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"table_id" text NOT NULL,
	"row_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"reason" text,
	"snapshot" text NOT NULL,
	"result" text,
	"result_private" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"stop_requested_at" timestamp with time zone,
	"stop_reason" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_work_state_chk" CHECK ("issue_work"."state" in ('open','done','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "read_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "from_work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_work" ADD CONSTRAINT "issue_work_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_work_open_row_uidx" ON "issue_work" USING btree ("row_id") WHERE "issue_work"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_work_run_uidx" ON "issue_work" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "issue_work_open_idx" ON "issue_work" USING btree ("space_id") WHERE "issue_work"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "issue_work_row_idx" ON "issue_work" USING btree ("table_id","row_id","created_at");--> statement-breakpoint
-- GĐ 4 đợt 2: người bấm đọc được việc của mình (thread, bản chụp); người khác chỉ xem tình trạng qua hàm bên dưới. Chỉ hệ thống ghi.
ALTER TABLE issue_work ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY issue_work_read ON issue_work FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND requested_by = current_setting('app.user_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON issue_work FROM aris_app;
--> statement-breakpoint
-- Tình trạng suy ra từ lượt (không lưu hai nơi). `result` (ciphertext) chỉ trả khi không riêng tư, đã đăng, hoặc người gọi là người bấm.
CREATE FUNCTION aris_issue_work_status(p_table_id text, p_row_ids text[])
RETURNS TABLE (id text, space_id text, row_id text, bot_id text, bot_name text, requested_by text, requested_by_name text, state text, reason text,
  result_private boolean, published boolean, result text, created_at timestamptz, started_at timestamptz, ended_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT w.id, w.space_id, w.row_id, w.bot_id, b.name, w.requested_by, u.name,
    CASE WHEN w.state <> 'open' THEN w.state
      WHEN r.status IN ('waiting', 'queued') THEN 'queued'
      WHEN r.status = 'parked' THEN 'waiting'
      WHEN EXISTS (SELECT 1 FROM waiting_card c WHERE c.run_id = w.run_id AND c.closed_at IS NULL) THEN 'waiting'
      ELSE 'running' END,
    w.reason, w.result_private, w.published_at IS NOT NULL,
    CASE WHEN NOT w.result_private OR w.published_at IS NOT NULL OR w.requested_by = current_setting('app.user_id', true) THEN w.result END,
    w.created_at, w.started_at, w.ended_at
  FROM issue_work w
  JOIN run r ON r.id = w.run_id
  JOIN bot b ON b.id = w.bot_id
  JOIN "user" u ON u.id = w.requested_by
  WHERE w.table_id = p_table_id AND (p_row_ids IS NULL OR w.row_id = ANY (p_row_ids))
    AND w.org_id = current_setting('app.org_id', true) AND w.space_id IN (SELECT aris_user_space_ids())
  ORDER BY w.created_at DESC, w.id DESC
  LIMIT 1000
$$;
--> statement-breakpoint
-- Dấu xin dừng, ghi cùng giao dịch với lần ghi bảng. Chỉ đặt hai cột; `aris_app` phải là thành viên space của bảng.
CREATE FUNCTION aris_issue_work_stop(p_table_id text, p_row_ids text[], p_reason text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE issue_work SET stop_requested_at = coalesce(stop_requested_at, now()), stop_reason = coalesce(stop_reason, p_reason)
  WHERE table_id = p_table_id AND (p_row_ids IS NULL OR row_id = ANY (p_row_ids)) AND ended_at IS NULL
    AND (session_user <> 'aris_app' OR (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())))
$$;
