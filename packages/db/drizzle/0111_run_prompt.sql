CREATE TABLE "run_prompt" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"payload" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "run_prompt" ADD CONSTRAINT "run_prompt_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_prompt" ADD CONSTRAINT "run_prompt_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_prompt" ADD CONSTRAINT "run_prompt_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_prompt_run_seq_idx" ON "run_prompt" USING btree ("run_id","seq");
--> statement-breakpoint
-- Lời nhắn chờ: chỉ hệ thống đọc. aris_app không đọc, không ghi trực tiếp; API ghi qua hàm bên dưới.
ALTER TABLE run_prompt ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON run_prompt FROM aris_app;
--> statement-breakpoint
-- Chỉ ghi cho lượt chưa từng bắt đầu, ở thread của chính người gọi (thread chủ bot có user_id trống thì người gọi phải là chủ bot).
CREATE OR REPLACE FUNCTION aris_save_run_prompt(p_id text, p_run_id text, p_payload text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.run_prompt (id, org_id, space_id, run_id, seq, payload)
  SELECT p_id, r.org_id, r.space_id, r.id, (SELECT coalesce(max(p.seq), 0) + 1 FROM public.run_prompt p WHERE p.run_id = r.id), p_payload
  FROM public.run r JOIN public.thread t ON t.id = r.thread_id JOIN public.bot b ON b.id = r.bot_id
  WHERE r.id = p_run_id AND r.started_at IS NULL AND r.status IN ('queued', 'waiting')
    AND r.org_id = current_setting('app.org_id', true) AND r.space_id IN (SELECT aris_user_space_ids())
    AND (t.user_id = current_setting('app.user_id', true) OR (t.user_id IS NULL AND b.owner_id = current_setting('app.user_id', true)))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_save_run_prompt(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_save_run_prompt(text, text, text) TO aris_app;
