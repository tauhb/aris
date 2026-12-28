-- NC25b Task 8 (Email tới), tách khỏi 0097 vì 0097 đã gộp main 05/12/2026. Bảng workflow_mail_* vẫn REVOKE ALL khỏi aris_app từ 0097 (cột mới đi theo);
-- cột mới của workflow theo RLS và quyền sẵn có của bảng. Con trỏ cũ (chưa ai ghi trước Task 8) bị xoá: runtime đặt lại từ workflow.mail_since.
DELETE FROM "workflow_mail_cursor";--> statement-breakpoint
ALTER TABLE "workflow_mail_cursor" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow" ADD COLUMN "mail_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_mail_cursor" ADD COLUMN "started_at" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_mail_seen" ADD COLUMN "sender" text;--> statement-breakpoint
ALTER TABLE "workflow_mail_sent" ADD COLUMN "kind" text DEFAULT 'send' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_mail_sent" ADD COLUMN "step_run_id" text;--> statement-breakpoint
CREATE INDEX "workflow_mail_seen_sender_idx" ON "workflow_mail_seen" USING btree ("workflow_id","sender","seen_at");