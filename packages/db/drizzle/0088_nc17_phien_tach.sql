CREATE TABLE "chat_session" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"segment" integer NOT NULL,
	"reason" text NOT NULL,
	"handoff_source" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_turn_at" timestamp with time zone,
	"last_input_tokens" integer,
	"context_window" integer,
	CONSTRAINT "chat_session_reason_chk" CHECK ("chat_session"."reason" in ('first','user','idle','full','route')),
	CONSTRAINT "chat_session_handoff_chk" CHECK ("chat_session"."handoff_source" is null or "chat_session"."handoff_source" in ('helper','fallback'))
);
--> statement-breakpoint
ALTER TABLE "chat_session" ADD CONSTRAINT "chat_session_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_session" ADD CONSTRAINT "chat_session_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_session_thread_segment_uidx" ON "chat_session" USING btree ("thread_id","segment");--> statement-breakpoint
ALTER TABLE chat_session ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON chat_session FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON chat_session TO aris_app;
--> statement-breakpoint
-- Ai đọc được thread (theo RLS của thread) thì đọc được phiên của nó. Ghi chỉ runtime (chủ DB).
CREATE POLICY chat_session_read ON chat_session FOR SELECT
  USING (org_id = current_setting('app.org_id', true) AND EXISTS (SELECT 1 FROM thread t WHERE t.id = chat_session.thread_id));
