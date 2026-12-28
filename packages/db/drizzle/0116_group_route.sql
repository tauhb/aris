CREATE TABLE "group_route" (
	"message_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"status" text NOT NULL,
	"stage" text,
	"reason" text NOT NULL,
	"candidate_bot_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"selected_bot_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"run_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"model" text,
	"latency_ms" integer,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "group_route_status_chk" CHECK ("group_route"."status" in ('pending','decided','cancelled','expired'))
);
--> statement-breakpoint
ALTER TABLE "group_member" ADD COLUMN "auto_reply" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "may_pass" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "group_route" ADD CONSTRAINT "group_route_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_route" ADD CONSTRAINT "group_route_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_route" ADD CONSTRAINT "group_route_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_route" ADD CONSTRAINT "group_route_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_route_pending_idx" ON "group_route" USING btree ("created_at") WHERE "group_route"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "group_route_created_idx" ON "group_route" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "group_route_thread_idx" ON "group_route" USING btree ("thread_id");
--> statement-breakpoint
ALTER TABLE group_route ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON group_route FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON group_route TO aris_app;
--> statement-breakpoint
CREATE POLICY group_route_read ON group_route FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
-- API ghi log cùng transaction với tin: chỉ cho tin của chính người đang gửi, ở thread nhóm họ thấy. Đã có dòng thì giữ dòng cũ.
CREATE OR REPLACE FUNCTION aris_add_group_route(p_message_id text, p_status text, p_stage text, p_reason text, p_error text, p_candidates text[], p_selected text[], p_runs text[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.group_route (message_id, org_id, space_id, thread_id, status, stage, reason, error_code, candidate_bot_ids, selected_bot_ids, run_ids, decided_at)
  SELECT m.id, m.org_id, m.space_id, m.thread_id, p_status, p_stage, p_reason, p_error, p_candidates, p_selected, p_runs, CASE WHEN p_status = 'pending' THEN NULL ELSE now() END
  FROM public.message m JOIN public.thread t ON t.id = m.thread_id
  WHERE m.id = p_message_id AND t.kind = 'group' AND m.role = 'user'
    AND m.author_id = current_setting('app.user_id', true) AND m.org_id = current_setting('app.org_id', true)
    AND m.space_id IN (SELECT aris_user_space_ids())
  ON CONFLICT (message_id) DO NOTHING
$$;
--> statement-breakpoint
-- Trả id tin của các dòng vừa huỷ để API báo cho mọi người đang mở nhóm.
CREATE OR REPLACE FUNCTION aris_cancel_group_routes(p_thread_id text) RETURNS SETOF text
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.group_route SET status = 'cancelled', decided_at = now()
  WHERE thread_id = p_thread_id AND status = 'pending' AND org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())
  RETURNING message_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_add_group_route(text, text, text, text, text, text[], text[], text[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_cancel_group_routes(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_add_group_route(text, text, text, text, text, text[], text[], text[]) TO aris_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_cancel_group_routes(text) TO aris_app;
