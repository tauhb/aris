CREATE TABLE "backup_run" (
	"id" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"bytes" bigint,
	"destination" text,
	"error_code" text,
	"manifest_sha256" text
);
--> statement-breakpoint
REVOKE ALL ON "backup_run" FROM aris_app;
