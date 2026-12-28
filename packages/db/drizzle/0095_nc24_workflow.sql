CREATE TABLE "workflow_draft_backup" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"graph" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"bot_id" text NOT NULL,
	"by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "workflow_step_run" DROP CONSTRAINT "workflow_step_run_wait_chk";--> statement-breakpoint
ALTER TABLE "workflow" ADD COLUMN "alert" jsonb;--> statement-breakpoint
ALTER TABLE "workflow" ADD COLUMN "consent" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD COLUMN "bindings" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "taint_seq" integer;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "consent" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD COLUMN "retry_left" integer;--> statement-breakpoint
ALTER TABLE "workflow_draft_backup" ADD CONSTRAINT "workflow_draft_backup_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_draft_backup" ADD CONSTRAINT "workflow_draft_backup_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_draft_backup_wf_idx" ON "workflow_draft_backup" USING btree ("workflow_id","created_at");--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD CONSTRAINT "workflow_step_run_wait_chk" CHECK ("workflow_step_run"."wait_reason" is null or "workflow_step_run"."wait_reason" in ('bot','approval','timer','link','email','retry'));
--> statement-breakpoint
ALTER TABLE workflow_draft_backup ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_draft_backup_read ON workflow_draft_backup FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON workflow_draft_backup FROM aris_app;
