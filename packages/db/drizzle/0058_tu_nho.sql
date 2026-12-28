ALTER TABLE "bot" ADD COLUMN "memory_review" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "memory_review" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "helper_model" text;