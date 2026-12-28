CREATE TABLE "bot_draft" (
	"bot_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"spec" text NOT NULL,
	"skill_overrides" text NOT NULL,
	"base_version" integer NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"test_thread_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_test_case" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"position" integer NOT NULL,
	"message" text NOT NULL,
	"must_include" text[] DEFAULT '{}'::text[] NOT NULL,
	"must_exclude" text[] DEFAULT '{}'::text[] NOT NULL,
	"rubric" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_test_result" (
	"run_id" text NOT NULL,
	"case_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"side" text NOT NULL,
	"passed" boolean,
	"reply" text NOT NULL,
	"reasons" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_test_result_run_id_case_id_side_pk" PRIMARY KEY("run_id","case_id","side")
);
--> statement-breakpoint
CREATE TABLE "bot_test_run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"candidate_kind" text NOT NULL,
	"candidate_version" integer,
	"baseline_version" integer NOT NULL,
	"candidate_spec" text NOT NULL,
	"candidate_skills" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"stop_reason" text,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"attached_version" integer,
	"started_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bot_test_thread" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"purpose" text NOT NULL,
	"test_run_id" text,
	"spec" text NOT NULL,
	"skill_overrides" text NOT NULL,
	"auto_deny" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_version" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"version" integer NOT NULL,
	"spec" text NOT NULL,
	"spec_hash" text NOT NULL,
	"skill_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text NOT NULL,
	"restored_from" integer,
	"changed_by" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_version_skill" (
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"skill_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "bot_version_skill_bot_id_skill_id_content_hash_pk" PRIMARY KEY("bot_id","skill_id","content_hash")
);
--> statement-breakpoint
ALTER TABLE "bot_draft" ADD CONSTRAINT "bot_draft_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_draft" ADD CONSTRAINT "bot_draft_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_draft" ADD CONSTRAINT "bot_draft_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_draft" ADD CONSTRAINT "bot_draft_test_thread_id_thread_id_fk" FOREIGN KEY ("test_thread_id") REFERENCES "public"."thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_case" ADD CONSTRAINT "bot_test_case_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_case" ADD CONSTRAINT "bot_test_case_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_case" ADD CONSTRAINT "bot_test_case_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_result" ADD CONSTRAINT "bot_test_result_run_id_bot_test_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."bot_test_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_result" ADD CONSTRAINT "bot_test_result_case_id_bot_test_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."bot_test_case"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_result" ADD CONSTRAINT "bot_test_result_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_result" ADD CONSTRAINT "bot_test_result_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_run" ADD CONSTRAINT "bot_test_run_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_run" ADD CONSTRAINT "bot_test_run_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_run" ADD CONSTRAINT "bot_test_run_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_thread" ADD CONSTRAINT "bot_test_thread_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_thread" ADD CONSTRAINT "bot_test_thread_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_thread" ADD CONSTRAINT "bot_test_thread_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_test_thread" ADD CONSTRAINT "bot_test_thread_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version" ADD CONSTRAINT "bot_version_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version" ADD CONSTRAINT "bot_version_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version" ADD CONSTRAINT "bot_version_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version_skill" ADD CONSTRAINT "bot_version_skill_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version_skill" ADD CONSTRAINT "bot_version_skill_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_version_skill" ADD CONSTRAINT "bot_version_skill_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_test_case_bot_idx" ON "bot_test_case" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "bot_test_thread_run_idx" ON "bot_test_thread" USING btree ("test_run_id");--> statement-breakpoint
CREATE INDEX "bot_test_run_bot_idx" ON "bot_test_run" USING btree ("bot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_version_bot_ver_uidx" ON "bot_version" USING btree ("bot_id","version");--> statement-breakpoint
ALTER TABLE bot_version ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_version_tenant ON bot_version USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_version_skill ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_version_skill_tenant ON bot_version_skill USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_draft ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_draft_tenant ON bot_draft USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_test_thread ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_test_thread_tenant ON bot_test_thread USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_test_case ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_test_case_tenant ON bot_test_case USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_test_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_test_run_tenant ON bot_test_run USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
ALTER TABLE bot_test_result ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_test_result_tenant ON bot_test_result USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
