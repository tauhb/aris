CREATE TABLE "side_chat" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "side_entry" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"side_chat_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"seq" integer NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"status" text DEFAULT 'answering' NOT NULL,
	"error" text,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "side_entry_status_chk" CHECK ("side_entry"."status" in ('answering','done','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "side_chat" ADD CONSTRAINT "side_chat_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "side_chat" ADD CONSTRAINT "side_chat_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "side_chat" ADD CONSTRAINT "side_chat_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "side_entry" ADD CONSTRAINT "side_entry_side_chat_id_side_chat_id_fk" FOREIGN KEY ("side_chat_id") REFERENCES "public"."side_chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "side_entry" ADD CONSTRAINT "side_entry_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "side_entry" ADD CONSTRAINT "side_entry_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "side_chat_thread_user_idx" ON "side_chat" USING btree ("thread_id","user_id");--> statement-breakpoint
CREATE INDEX "side_chat_updated_idx" ON "side_chat" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "side_entry_chat_seq_uq" ON "side_entry" USING btree ("side_chat_id","seq");--> statement-breakpoint
-- Hỏi ngang: chỉ người của cuộc thấy và sửa, trong đúng org và space của mình. side_entry nhân bản org/space/user để policy không cần join.
ALTER TABLE side_chat ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY side_chat_own ON side_chat
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true)
    AND EXISTS (SELECT 1 FROM thread t WHERE t.id = thread_id AND t.org_id = side_chat.org_id AND t.space_id = side_chat.space_id
      AND t.user_id = current_setting('app.user_id', true) AND t.kind = 'bot'));
--> statement-breakpoint
ALTER TABLE side_entry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY side_entry_own ON side_entry
  USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND user_id = current_setting('app.user_id', true)
    AND EXISTS (SELECT 1 FROM side_chat c WHERE c.id = side_chat_id AND c.org_id = side_entry.org_id AND c.space_id = side_entry.space_id AND c.user_id = side_entry.user_id));
