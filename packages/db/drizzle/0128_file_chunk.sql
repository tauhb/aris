CREATE TABLE "file_chunk" (
	"file_id" text NOT NULL,
	"idx" integer NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "file_chunk_file_id_idx_pk" PRIMARY KEY("file_id","idx")
);
--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "chunk_count" integer;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "unsent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "ready" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "file_chunk" ADD CONSTRAINT "file_chunk_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_chunk" ADD CONSTRAINT "file_chunk_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_deleted_by_user_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_trash_idx" ON "file" USING btree ("deleted_at") WHERE "file"."deleted_at" is not null;--> statement-breakpoint
-- Ciphertext không nén được: để ngoài dòng, không thử nén.
ALTER TABLE "file_chunk" ALTER COLUMN "data" SET STORAGE EXTERNAL;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON file_chunk TO aris_app;
--> statement-breakpoint
ALTER TABLE file_chunk ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY file_chunk_tenant ON file_chunk USING (org_id = current_setting('app.org_id', true) AND space_id IN (SELECT aris_user_space_ids()));
