CREATE TABLE "kb_collection_steward" (
	"collection_id" text NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	CONSTRAINT "kb_collection_steward_collection_id_user_id_pk" PRIMARY KEY("collection_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "kb_librarian" (
	"collection_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"distilled_at" timestamp with time zone,
	"linted_at" timestamp with time zone,
	"reviewed_week" date,
	"locked_until" timestamp with time zone,
	"run_requested_at" timestamp with time zone,
	"last_run" jsonb,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dismissed_topics" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kb_link_check" (
	"org_id" text NOT NULL,
	"url_hash" text NOT NULL,
	"ok" boolean NOT NULL,
	"status" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kb_link_check_org_id_url_hash_pk" PRIMARY KEY("org_id","url_hash")
);
--> statement-breakpoint
CREATE TABLE "kb_lint_issue" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"detail" text,
	"refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"dismissed_by" text,
	CONSTRAINT "kb_lint_issue_kind_chk" CHECK ("kb_lint_issue"."kind" in ('stale','missing_source','broken_link','source_error','duplicate','conflict')),
	CONSTRAINT "kb_lint_issue_status_chk" CHECK ("kb_lint_issue"."status" in ('open','resolved','dismissed'))
);
--> statement-breakpoint
CREATE TABLE "kb_page" (
	"source_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"topic_key" text NOT NULL,
	"summary" text,
	"cites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"human_edited_at" timestamp with time zone,
	"human_edited_by" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"distilled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "kb_page_input" (
	"page_id" text NOT NULL,
	"source_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	CONSTRAINT "kb_page_input_page_id_source_id_pk" PRIMARY KEY("page_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "kb_page_proposal" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"page_id" text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"base_revision" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"cites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"inputs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kb_page_proposal_reason_chk" CHECK ("kb_page_proposal"."reason" in ('stale','conflict')),
	CONSTRAINT "kb_page_proposal_status_chk" CHECK ("kb_page_proposal"."status" in ('pending','accepted','rejected','superseded'))
);
--> statement-breakpoint
CREATE TABLE "kb_page_revision" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"page_id" text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"cites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"author" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kb_review" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"week" date NOT NULL,
	"sections" jsonb NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kb_source" DROP CONSTRAINT "kb_source_kind_chk";--> statement-breakpoint
ALTER TABLE "kb_collection" ADD COLUMN "required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kb_collection_steward" ADD CONSTRAINT "kb_collection_steward_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_collection_steward" ADD CONSTRAINT "kb_collection_steward_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_collection_steward" ADD CONSTRAINT "kb_collection_steward_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_librarian" ADD CONSTRAINT "kb_librarian_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_librarian" ADD CONSTRAINT "kb_librarian_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_link_check" ADD CONSTRAINT "kb_link_check_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_lint_issue" ADD CONSTRAINT "kb_lint_issue_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_lint_issue" ADD CONSTRAINT "kb_lint_issue_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page" ADD CONSTRAINT "kb_page_source_id_kb_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."kb_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page" ADD CONSTRAINT "kb_page_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page" ADD CONSTRAINT "kb_page_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_input" ADD CONSTRAINT "kb_page_input_page_id_kb_page_source_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."kb_page"("source_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_input" ADD CONSTRAINT "kb_page_input_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_proposal" ADD CONSTRAINT "kb_page_proposal_page_id_kb_page_source_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."kb_page"("source_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_proposal" ADD CONSTRAINT "kb_page_proposal_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_revision" ADD CONSTRAINT "kb_page_revision_page_id_kb_page_source_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."kb_page"("source_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_page_revision" ADD CONSTRAINT "kb_page_revision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_review" ADD CONSTRAINT "kb_review_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_review" ADD CONSTRAINT "kb_review_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kb_lint_issue_dedupe_uidx" ON "kb_lint_issue" USING btree ("collection_id","dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "kb_page_topic_uidx" ON "kb_page" USING btree ("collection_id","topic_key");--> statement-breakpoint
CREATE INDEX "kb_page_input_source_idx" ON "kb_page_input" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kb_page_proposal_pending_uidx" ON "kb_page_proposal" USING btree ("page_id") WHERE "kb_page_proposal"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "kb_page_revision_uidx" ON "kb_page_revision" USING btree ("page_id","revision");--> statement-breakpoint
CREATE INDEX "kb_page_revision_coll_time_idx" ON "kb_page_revision" USING btree ("collection_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kb_review_week_uidx" ON "kb_review" USING btree ("collection_id","week");--> statement-breakpoint
ALTER TABLE "kb_collection" ADD CONSTRAINT "kb_collection_required_chk" CHECK (not "kb_collection"."required" or "kb_collection"."scope" = 'org');--> statement-breakpoint
ALTER TABLE "kb_source" ADD CONSTRAINT "kb_source_kind_chk" CHECK ("kb_source"."kind" in ('file','url','note','page'));
--> statement-breakpoint
ALTER TABLE kb_librarian ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_librarian_read ON kb_librarian FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_librarian_write ON kb_librarian FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_collection_steward ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_collection_steward_read ON kb_collection_steward FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_collection_steward_write ON kb_collection_steward FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_page ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_page_read ON kb_page FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_page_write ON kb_page FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_page_input ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_page_input_read ON kb_page_input FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
-- Ghi khi nhận đề xuất: điều kiện theo bộ của trang (bảng không có space_id).
CREATE POLICY kb_page_input_write ON kb_page_input FOR ALL USING (org_id = current_setting('app.org_id', true)
    AND EXISTS (SELECT 1 FROM kb_page p WHERE p.source_id = kb_page_input.page_id AND aris_kb_source_writable(p.collection_id, p.space_id)))
  WITH CHECK (org_id = current_setting('app.org_id', true)
    AND EXISTS (SELECT 1 FROM kb_page p WHERE p.source_id = kb_page_input.page_id AND aris_kb_source_writable(p.collection_id, p.space_id)));
--> statement-breakpoint
ALTER TABLE kb_page_revision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_page_revision_read ON kb_page_revision FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_page_revision_write ON kb_page_revision FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_page_proposal ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_page_proposal_read ON kb_page_proposal FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_page_proposal_write ON kb_page_proposal FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
REVOKE INSERT, DELETE ON kb_page_proposal FROM aris_app;
--> statement-breakpoint
ALTER TABLE kb_lint_issue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_lint_issue_read ON kb_lint_issue FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_lint_issue_write ON kb_lint_issue FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
REVOKE INSERT, DELETE ON kb_lint_issue FROM aris_app;
--> statement-breakpoint
ALTER TABLE kb_link_check ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON kb_link_check FROM aris_app;
--> statement-breakpoint
ALTER TABLE kb_review ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_review_read ON kb_review FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON kb_review FROM aris_app;
