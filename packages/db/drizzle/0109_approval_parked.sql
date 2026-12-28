ALTER TABLE "approval_decision" ADD COLUMN "action_hash" text;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "resumable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "parked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD COLUMN "reported_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "approval_decision_parked_idx" ON "approval_decision" USING btree ("run_id") WHERE "approval_decision"."parked_at" is not null and "approval_decision"."applied_at" is null;