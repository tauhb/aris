ALTER TABLE "channel_outbox" ADD COLUMN "parts_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD COLUMN "parts_ids" text;