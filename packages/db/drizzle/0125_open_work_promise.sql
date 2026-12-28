ALTER TABLE "open_work" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "open_work" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "open_work" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "open_work" ADD COLUMN "check_run_id" text;--> statement-breakpoint
ALTER TABLE "open_work" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "open_work_due_idx" ON "open_work" USING btree ("due_at") WHERE "open_work"."state" = 'open' and "open_work"."due_at" is not null and "open_work"."notified_at" is null;--> statement-breakpoint
ALTER TABLE "open_work" ADD CONSTRAINT "open_work_source_chk" CHECK ("open_work"."source" in ('manual','promise'));
--> statement-breakpoint
-- GĐ 4 đợt 3: việc đang mở chỉ người của nó thấy và ghi; việc cũ chưa gắn người thì cả space. Không nêu WITH CHECK nên USING áp cho cả ghi.
ALTER POLICY open_work_tenant ON open_work USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()) AND (user_id IS NULL OR user_id = current_setting('app.user_id', true)));
