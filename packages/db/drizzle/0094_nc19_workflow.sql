CREATE TABLE "workflow" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_by" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"draft" jsonb NOT NULL,
	"draft_revision" integer DEFAULT 1 NOT NULL,
	"draft_pins" text,
	"current_version_id" text,
	"run_as" text,
	"form_code" text,
	"fail_streak" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "workflow_status_chk" CHECK ("workflow"."status" in ('draft','on','off'))
);
--> statement-breakpoint
CREATE TABLE "workflow_approval" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"step_run_id" text NOT NULL,
	"approvers" text[] NOT NULL,
	"proposal" text NOT NULL,
	"choices" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decision" text,
	"edited_proposal" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"closed_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_event" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"payload" text NOT NULL,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "workflow_run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"version_id" text,
	"graph_snapshot" jsonb,
	"mode" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"input" text,
	"tainted" boolean DEFAULT false NOT NULL,
	"run_as" text,
	"tested_step_id" text,
	"dedupe_key" text,
	"config_from_version" integer,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "workflow_run_mode_chk" CHECK ("workflow_run"."mode" in ('real','test')),
	CONSTRAINT "workflow_run_status_chk" CHECK ("workflow_run"."status" in ('queued','running','waiting','succeeded','failed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "workflow_step_run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"run_id" text NOT NULL,
	"step_id" text NOT NULL,
	"seq" integer NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"wait_reason" text,
	"due_at" timestamp with time zone,
	"input" text,
	"output" text,
	"state" text,
	"port" text,
	"bot_run_id" text,
	"error_code" text,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "workflow_step_run_status_chk" CHECK ("workflow_step_run"."status" in ('running','waiting','succeeded','failed','skipped','cancelled')),
	CONSTRAINT "workflow_step_run_wait_chk" CHECK ("workflow_step_run"."wait_reason" is null or "workflow_step_run"."wait_reason" in ('bot','approval','timer','link','email'))
);
--> statement-breakpoint
CREATE TABLE "workflow_version" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"version" integer NOT NULL,
	"graph" jsonb NOT NULL,
	"note" text,
	"published_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routine" DROP CONSTRAINT "routine_kind_chk";--> statement-breakpoint
ALTER TABLE "routine" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_run_as_user_id_fk" FOREIGN KEY ("run_as") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD CONSTRAINT "workflow_approval_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD CONSTRAINT "workflow_approval_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD CONSTRAINT "workflow_approval_step_run_id_workflow_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."workflow_step_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_approval" ADD CONSTRAINT "workflow_approval_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_event" ADD CONSTRAINT "workflow_event_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_event" ADD CONSTRAINT "workflow_event_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_version_id_workflow_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."workflow_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_run_as_user_id_fk" FOREIGN KEY ("run_as") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD CONSTRAINT "workflow_step_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD CONSTRAINT "workflow_step_run_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step_run" ADD CONSTRAINT "workflow_step_run_bot_run_id_run_id_fk" FOREIGN KEY ("bot_run_id") REFERENCES "public"."run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_version" ADD CONSTRAINT "workflow_version_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_version" ADD CONSTRAINT "workflow_version_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_version" ADD CONSTRAINT "workflow_version_published_by_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_space_idx" ON "workflow" USING btree ("space_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_form_code_uidx" ON "workflow" USING btree ("form_code") WHERE "workflow"."form_code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_approval_step_uidx" ON "workflow_approval" USING btree ("step_run_id");--> statement-breakpoint
CREATE INDEX "workflow_approval_open_idx" ON "workflow_approval" USING btree ("space_id") WHERE "workflow_approval"."decision" is null and "workflow_approval"."closed_reason" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_event_source_uidx" ON "workflow_event" USING btree ("workflow_id","source_key");--> statement-breakpoint
CREATE INDEX "workflow_event_pending_idx" ON "workflow_event" USING btree ("created_at") WHERE "workflow_event"."dispatched_at" is null;--> statement-breakpoint
CREATE INDEX "workflow_run_wf_idx" ON "workflow_run" USING btree ("workflow_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_dedupe_uq" ON "workflow_run" USING btree ("workflow_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "workflow_run_active_idx" ON "workflow_run" USING btree ("space_id","status") WHERE "workflow_run"."status" in ('queued','running');--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_step_run_seq_uidx" ON "workflow_step_run" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "workflow_step_run_due_idx" ON "workflow_step_run" USING btree ("due_at") WHERE "workflow_step_run"."status" = 'waiting' and "workflow_step_run"."due_at" is not null;--> statement-breakpoint
CREATE INDEX "workflow_step_run_bot_idx" ON "workflow_step_run" USING btree ("bot_run_id") WHERE "workflow_step_run"."bot_run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_version_uidx" ON "workflow_version" USING btree ("workflow_id","version");--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_workflow_uidx" ON "routine" USING btree ("workflow_id") WHERE "routine"."workflow_id" is not null and "routine"."archived_at" is null;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_kind_chk" CHECK ("routine"."kind" in ('routine','watch_account','workflow'));--> statement-breakpoint
ALTER TABLE workflow ADD CONSTRAINT workflow_current_version_fk FOREIGN KEY (current_version_id) REFERENCES workflow_version(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE workflow ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_all ON workflow USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE workflow_version ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_version_all ON workflow_version USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE workflow_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_run_all ON workflow_run USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE workflow_step_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_step_run_all ON workflow_step_run USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE workflow_approval ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_approval_read ON workflow_approval FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON workflow_approval FROM aris_app;
--> statement-breakpoint
ALTER TABLE workflow_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON workflow_event FROM aris_app;
--> statement-breakpoint
CREATE INDEX "workflow_event_dispatched_idx" ON "workflow_event" USING btree ("dispatched_at") WHERE "workflow_event"."dispatched_at" is not null;--> statement-breakpoint
CREATE INDEX "workflow_run_ended_idx" ON "workflow_run" USING btree ("ended_at") WHERE "workflow_run"."ended_at" is not null;
