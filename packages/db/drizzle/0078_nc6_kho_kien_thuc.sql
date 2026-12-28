CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "bot_kb_collection" (
	"bot_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_kb_collection_bot_id_collection_id_pk" PRIMARY KEY("bot_id","collection_id")
);
--> statement-breakpoint
CREATE TABLE "kb_chunk" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"source_id" text NOT NULL,
	"space_id" text,
	"ord" integer NOT NULL,
	"body" text NOT NULL,
	"loc" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tsv" "tsvector" NOT NULL,
	"embedding" vector(1024),
	"embed_model" text
);
--> statement-breakpoint
CREATE TABLE "kb_collection" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"space_id" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"for_guests" boolean DEFAULT false NOT NULL,
	"show_sources_to_guests" boolean DEFAULT false NOT NULL,
	"org_scope" jsonb,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "kb_collection_scope_chk" CHECK (("kb_collection"."scope" = 'space' and "kb_collection"."space_id" is not null and "kb_collection"."org_scope" is null) or ("kb_collection"."scope" = 'org' and "kb_collection"."space_id" is null and "kb_collection"."org_scope" is not null))
);
--> statement-breakpoint
CREATE TABLE "kb_search_log" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text,
	"query" text NOT NULL,
	"collection_ids" text[] NOT NULL,
	"hits" integer NOT NULL,
	"top_similarity" real,
	"guest" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kb_source" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"space_id" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"data" text,
	"url" text,
	"mime" text,
	"body" text,
	"content_hash" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"char_count" integer DEFAULT 0 NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "kb_source_kind_chk" CHECK ("kb_source"."kind" in ('file','url','note')),
	CONSTRAINT "kb_source_status_chk" CHECK ("kb_source"."status" in ('pending','processing','ready','ready_lexical','error'))
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "kb_docs_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "kb_embedding" text;--> statement-breakpoint
ALTER TABLE "bot_kb_collection" ADD CONSTRAINT "bot_kb_collection_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_kb_collection" ADD CONSTRAINT "bot_kb_collection_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_kb_collection" ADD CONSTRAINT "bot_kb_collection_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_chunk" ADD CONSTRAINT "kb_chunk_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_chunk" ADD CONSTRAINT "kb_chunk_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_chunk" ADD CONSTRAINT "kb_chunk_source_id_kb_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."kb_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_collection" ADD CONSTRAINT "kb_collection_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_collection" ADD CONSTRAINT "kb_collection_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_search_log" ADD CONSTRAINT "kb_search_log_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_source" ADD CONSTRAINT "kb_source_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_source" ADD CONSTRAINT "kb_source_collection_id_kb_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."kb_collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_chunk_collection_idx" ON "kb_chunk" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "kb_chunk_source_idx" ON "kb_chunk" USING btree ("source_id","ord");--> statement-breakpoint
CREATE INDEX "kb_chunk_tsv_idx" ON "kb_chunk" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "kb_chunk_embedding_idx" ON "kb_chunk" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "kb_collection_space_name_uidx" ON "kb_collection" USING btree ("space_id",lower("name")) WHERE "kb_collection"."archived_at" is null and "kb_collection"."scope" = 'space';--> statement-breakpoint
CREATE UNIQUE INDEX "kb_collection_org_name_uidx" ON "kb_collection" USING btree ("org_id",lower("name")) WHERE "kb_collection"."archived_at" is null and "kb_collection"."scope" = 'org';--> statement-breakpoint
CREATE INDEX "kb_search_log_org_time_idx" ON "kb_search_log" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "kb_source_collection_idx" ON "kb_source" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "kb_source_queue_idx" ON "kb_source" USING btree ("status","next_try_at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_kb_visible(p_collection text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.kb_collection k
    WHERE k.id = p_collection AND k.org_id = current_setting('app.org_id', true) AND k.archived_at IS NULL
      AND ((k.scope = 'space' AND k.space_id IN (SELECT aris_user_space_ids()))
        OR (k.scope = 'org' AND aris_scope_visible(k.org_scope))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_kb_visible(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_kb_visible(text) TO aris_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_kb_source_writable(p_collection text, p_space text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.kb_collection k
    WHERE k.id = p_collection AND k.org_id = current_setting('app.org_id', true)
      AND k.scope = 'space' AND k.space_id = p_space AND k.archived_at IS NULL
      AND p_space IN (SELECT aris_user_space_ids()))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_kb_source_writable(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_kb_source_writable(text, text) TO aris_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_bot_kb_attachable(p_bot text, p_collection text, p_space text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bot b, public.kb_collection k
    WHERE b.id = p_bot AND b.space_id = p_space AND b.org_id = current_setting('app.org_id', true)
      AND p_space IN (SELECT aris_user_space_ids())
      AND k.id = p_collection AND aris_kb_visible(k.id)
      AND (k.scope = 'org' OR k.space_id = p_space))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aris_bot_kb_attachable(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aris_bot_kb_attachable(text, text, text) TO aris_app;
--> statement-breakpoint
ALTER TABLE kb_collection ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_collection_read ON kb_collection FOR SELECT USING (org_id = current_setting('app.org_id', true) AND (
  (scope = 'space' AND space_id IN (SELECT aris_user_space_ids())) OR (scope = 'org' AND archived_at IS NULL AND aris_scope_visible(org_scope))));
--> statement-breakpoint
CREATE POLICY kb_collection_write ON kb_collection FOR INSERT WITH CHECK (org_id = current_setting('app.org_id', true) AND scope = 'space' AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
CREATE POLICY kb_collection_update ON kb_collection FOR UPDATE USING (org_id = current_setting('app.org_id', true) AND scope = 'space' AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND scope = 'space' AND space_id IN (SELECT aris_user_space_ids()));
--> statement-breakpoint
REVOKE DELETE ON kb_collection FROM aris_app;
--> statement-breakpoint
ALTER TABLE kb_source ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_source_read ON kb_source FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
CREATE POLICY kb_source_write ON kb_source FOR ALL USING (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_kb_source_writable(collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_chunk ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY kb_chunk_read ON kb_chunk FOR SELECT USING (org_id = current_setting('app.org_id', true) AND aris_kb_visible(collection_id));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON kb_chunk FROM aris_app;
--> statement-breakpoint
ALTER TABLE bot_kb_collection ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_kb_collection_tenant ON bot_kb_collection USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()))
  WITH CHECK (org_id = current_setting('app.org_id', true) AND aris_bot_kb_attachable(bot_id, collection_id, space_id));
--> statement-breakpoint
ALTER TABLE kb_search_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON kb_search_log FROM aris_app;
--> statement-breakpoint
CREATE POLICY kb_search_log_read ON kb_search_log FOR SELECT USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
