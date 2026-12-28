CREATE TABLE "waiting_card" (
	"message_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text,
	"kind" text NOT NULL,
	"assignee_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"remind_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_card" ADD CONSTRAINT "waiting_card_assignee_user_id_user_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waiting_card_assignee_idx" ON "waiting_card" USING btree ("assignee_user_id","expires_at") WHERE "waiting_card"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "waiting_card_due_idx" ON "waiting_card" USING btree ("expires_at") WHERE "waiting_card"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "waiting_card_run_idx" ON "waiting_card" USING btree ("run_id") WHERE "waiting_card"."closed_at" is null;--> statement-breakpoint
-- Chỉ mục thẻ chờ: người nhận đọc được dòng của mình, không ai ghi qua aris_app. Đóng thẻ từ API đi qua hàm bên dưới.
ALTER TABLE waiting_card ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON waiting_card FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON waiting_card TO aris_app;
--> statement-breakpoint
CREATE POLICY waiting_card_read ON waiting_card FOR SELECT TO aris_app
  USING (org_id = current_setting('app.org_id', true) AND assignee_user_id = current_setting('app.user_id', true));
--> statement-breakpoint
-- API sửa thẻ (ví dụ duyệt thẻ app-public) chạy bằng aris_app: chỉ được đóng, và chỉ thẻ nằm ở tin mà người đó sửa được (cùng điều kiện với message_update), nên không ai giấu được thẻ ở thread riêng của người khác.
CREATE OR REPLACE FUNCTION aris_close_waiting_card(p_message_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.waiting_card SET closed_at = now()
  WHERE message_id = p_message_id AND closed_at IS NULL
    AND org_id = current_setting('app.org_id', true)
    AND space_id IN (SELECT aris_user_space_ids())
    AND thread_id IN (SELECT id FROM public.thread WHERE kind = 'group' OR user_id IS NULL OR user_id = current_setting('app.user_id', true))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_close_waiting_card(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_close_waiting_card(text) TO aris_app;
