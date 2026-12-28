ALTER TABLE "organization" ADD COLUMN "brave_key" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "tavily_key" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "search_chain" jsonb;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "search_errors" jsonb DEFAULT '{}'::jsonb NOT NULL;