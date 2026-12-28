CREATE TABLE "kb_fact" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"position" integer NOT NULL,
	"question" text NOT NULL,
	"expected" text NOT NULL,
	"keywords" text NOT NULL,
	"status" text DEFAULT 'unchecked' NOT NULL,
	"verdict_by" text,
	"reason" text,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"check_model" text,
	"check_by" text,
	"locked_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kb_fact_status_chk" CHECK ("kb_fact"."status" in ('unchecked','queued','checking','covered','partial','missing','error'))
);
--> statement-breakpoint
CREATE TABLE "kb_gap_topic" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"collection_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"title" text NOT NULL,
	"centroid" vector(1024),
	"embed_model" text,
	"member_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"covered_source_id" text,
	"status_by" text,
	"status_at" timestamp with time zone,
	"draft_title" text,
	"draft_body" text,
	"draft_note" text,
	"draft_state" text DEFAULT 'none' NOT NULL,
	"draft_error" text,
	"draft_by" text,
	"draft_at" timestamp with time zone,
	"draft_model" text,
	"draft_edited" boolean DEFAULT false NOT NULL,
	"draft_locked_until" timestamp with time zone,
	"draft_attempts" integer DEFAULT 0 NOT NULL,
	"draft_next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kb_gap_topic_status_chk" CHECK ("kb_gap_topic"."status" in ('open','dismissed','covered')),
	CONSTRAINT "kb_gap_topic_draft_chk" CHECK ("kb_gap_topic"."draft_state" in ('none','queued','drafting','ready','error'))
);
--> statement-breakpoint
ALTER TABLE "kb_collection" ADD COLUMN "sources_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "answer_cited" boolean;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "query_embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "query_embed_model" text;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "gap_topic_id" text;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "grouped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD COLUMN "reranked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "content_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kb_source" ADD COLUMN "gap_topic_id" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "kb_rerank" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kb_fact" ADD CONSTRAINT "kb_fact_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_fact" ADD CONSTRAINT "kb_fact_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_gap_topic" ADD CONSTRAINT "kb_gap_topic_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_gap_topic" ADD CONSTRAINT "kb_gap_topic_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_gap_topic" ADD CONSTRAINT "kb_gap_topic_covered_source_id_kb_source_id_fk" FOREIGN KEY ("covered_source_id") REFERENCES "public"."kb_source"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_fact_collection_idx" ON "kb_fact" USING btree ("collection_id","position");--> statement-breakpoint
CREATE INDEX "kb_fact_queue_idx" ON "kb_fact" USING btree ("status");--> statement-breakpoint
CREATE INDEX "kb_gap_topic_space_idx" ON "kb_gap_topic" USING btree ("space_id","status");--> statement-breakpoint
CREATE INDEX "kb_gap_topic_draft_q_idx" ON "kb_gap_topic" USING btree ("draft_state","draft_next_try_at");--> statement-breakpoint
CREATE INDEX "kb_source_gap_topic_idx" ON "kb_source" USING btree ("gap_topic_id") WHERE "kb_source"."gap_topic_id" is not null;--> statement-breakpoint
CREATE INDEX "kb_search_log_ungrouped_idx" ON "kb_search_log" USING btree ("org_id","created_at") WHERE "kb_search_log"."grouped_at" is null;--> statement-breakpoint
CREATE INDEX "kb_search_log_topic_idx" ON "kb_search_log" USING btree ("gap_topic_id");--> statement-breakpoint
CREATE INDEX "kb_search_log_run_idx" ON "kb_search_log" USING btree ("run_id");--> statement-breakpoint
ALTER TABLE kb_source ADD CONSTRAINT kb_source_gap_topic_fk FOREIGN KEY (gap_topic_id) REFERENCES kb_gap_topic(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE kb_search_log ADD CONSTRAINT kb_search_log_gap_topic_fk FOREIGN KEY (gap_topic_id) REFERENCES kb_gap_topic(id) ON DELETE SET NULL;--> statement-breakpoint
UPDATE kb_source SET content_updated_at = coalesce(processed_at, created_at) WHERE content_updated_at IS NULL;--> statement-breakpoint
ALTER TABLE kb_gap_topic ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY kb_gap_topic_read ON kb_gap_topic FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));--> statement-breakpoint
CREATE POLICY kb_gap_topic_update ON kb_gap_topic FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids())) WITH CHECK (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));--> statement-breakpoint
REVOKE INSERT, DELETE ON kb_gap_topic FROM aris_app;--> statement-breakpoint
REVOKE UPDATE ON kb_gap_topic FROM aris_app;--> statement-breakpoint
GRANT UPDATE (title, status, covered_source_id, status_by, status_at, draft_title, draft_body, draft_note, draft_state, draft_error, draft_by, draft_at, draft_model, draft_edited, draft_attempts, draft_next_try_at, updated_at) ON kb_gap_topic TO aris_app;--> statement-breakpoint
ALTER TABLE kb_fact ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY kb_fact_read ON kb_fact FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));--> statement-breakpoint
CREATE POLICY kb_fact_write ON kb_fact FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id)) WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));--> statement-breakpoint
REVOKE UPDATE ON kb_fact FROM aris_app;--> statement-breakpoint
GRANT UPDATE (question, expected, keywords, status, verdict_by, reason, evidence, check_by, updated_at) ON kb_fact TO aris_app;--> statement-breakpoint
REVOKE UPDATE ON kb_search_log FROM aris_app;
