ALTER TABLE "approval_decision" ADD COLUMN "applied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "skipped" boolean DEFAULT false NOT NULL;