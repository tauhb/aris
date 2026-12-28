DROP INDEX "thread_bot_uidx";--> statement-breakpoint
DROP INDEX "memory_document_bot_uidx";--> statement-breakpoint
ALTER TABLE "bot_message" ADD COLUMN "origin_user_id" text;--> statement-breakpoint
ALTER TABLE "memory_document" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "segment" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_message" ADD CONSTRAINT "bot_message_origin_user_id_user_id_fk" FOREIGN KEY ("origin_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_document" ADD CONSTRAINT "memory_document_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_user_idx" ON "run" USING btree ("bot_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "thread_bot_user_uidx" ON "thread" USING btree ("bot_id","user_id") WHERE "thread"."kind" = 'bot';--> statement-breakpoint
CREATE UNIQUE INDEX "memory_document_bot_uidx" ON "memory_document" USING btree ("space_id","bot_id","user_id") WHERE "memory_document"."scope" = 'bot';--> statement-breakpoint
-- Dữ liệu cũ: thread bot, lượt trong thread đó và ghi chú riêng của bot đều thuộc chủ bot. Tin người khác đã nhắn ở lại thread chủ bot.
UPDATE thread t SET user_id = b.owner_id FROM bot b WHERE t.bot_id = b.id AND t.kind = 'bot' AND t.user_id IS NULL;
--> statement-breakpoint
UPDATE run r SET user_id = t.user_id FROM thread t WHERE r.thread_id = t.id AND t.kind = 'bot' AND r.user_id IS NULL;
--> statement-breakpoint
UPDATE memory_document d SET user_id = b.owner_id FROM bot b WHERE d.bot_id = b.id AND d.scope = 'bot' AND d.user_id IS NULL;
--> statement-breakpoint
-- last_read_seq cũ là seq trong thread của chủ bot: người khác bắt đầu lại ở thread riêng.
UPDATE bot_user_state s SET last_read_seq = 0 FROM bot b WHERE s.bot_id = b.id AND s.user_id <> b.owner_id;
