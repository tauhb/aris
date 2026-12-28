ALTER TABLE "run" ADD COLUMN "parked_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "parked_ms" bigint DEFAULT 0 NOT NULL;