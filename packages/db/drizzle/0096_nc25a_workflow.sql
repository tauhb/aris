ALTER TABLE "workflow_step_run" DROP CONSTRAINT "workflow_step_run_wait_chk";--> statement-breakpoint
ALTER TABLE "data_table_event" ADD COLUMN "chain" jsonb;--> statement-breakpoint
ALTER TABLE "routine_run" ADD COLUMN "chain" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD COLUMN "items" text;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD COLUMN "columns" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD COLUMN "picked" integer[];--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "parent_run_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "parent_step_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "child_kind" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "child_index" integer;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "root_run_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "chain" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "chain_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "entry_step_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "stop_step_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "triggered_by" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "grants" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_version" ADD COLUMN "children" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_parent_run_id_workflow_run_id_fk" FOREIGN KEY ("parent_run_id") REFERENCES "public"."workflow_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_child_uq" ON "workflow_run" USING btree ("parent_run_id","parent_step_id","child_index");--> statement-breakpoint
CREATE INDEX "workflow_run_root_idx" ON "workflow_run" USING btree ("root_run_id");--> statement-breakpoint
CREATE INDEX "workflow_run_chain_idx" ON "workflow_run" USING btree ("chain_id") WHERE "workflow_run"."parent_run_id" is null;--> statement-breakpoint
CREATE INDEX "workflow_step_run_children_idx" ON "workflow_step_run" USING btree ("started_at","id") WHERE "workflow_step_run"."status" = 'waiting' and "workflow_step_run"."wait_reason" = 'children';--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_child_kind_chk" CHECK ("workflow_run"."child_kind" is null or "workflow_run"."child_kind" in ('call','item','branch'));--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_child_shape_chk" CHECK (("workflow_run"."parent_run_id" is null and "workflow_run"."child_kind" is null and "workflow_run"."parent_step_id" is null and "workflow_run"."child_index" is null and "workflow_run"."root_run_id" is null) or ("workflow_run"."parent_run_id" is not null and "workflow_run"."child_kind" is not null and "workflow_run"."parent_step_id" is not null and "workflow_run"."child_index" is not null and "workflow_run"."root_run_id" is not null));--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD CONSTRAINT "workflow_step_run_wait_chk" CHECK ("workflow_step_run"."wait_reason" is null or "workflow_step_run"."wait_reason" in ('bot','approval','timer','link','email','retry','children'));--> statement-breakpoint
-- NC25a, đồng ý theo tham số: giữ nguyên từ Task 1, chạy sau phần lược đồ.
UPDATE "workflow" SET "consent" = "consent" || jsonb_build_object('versionId', "current_version_id") WHERE "consent" ? 'keys' AND NOT ("consent" ? 'items') AND NOT ("consent" ? 'versionId');--> statement-breakpoint
-- Chỉ lần chạy còn đọc lại đồng ý (đang chạy, đang chờ, chờ chạy, hoặc lỗi còn chạy lại được); succeeded/cancelled không bao giờ đọc lại.
UPDATE "workflow_run" SET "consent" = "consent" || jsonb_build_object('versionId', "version_id") WHERE "consent" ? 'keys' AND NOT ("consent" ? 'items') AND NOT ("consent" ? 'versionId') AND "status" NOT IN ('succeeded','cancelled');
