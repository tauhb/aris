ALTER TABLE "model_credential" ADD COLUMN "auth_kind" text DEFAULT 'api_key' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "account_ref" text;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "context_windows" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "plan_usage" jsonb;