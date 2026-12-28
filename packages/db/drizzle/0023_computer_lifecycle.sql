ALTER TABLE "bot" ADD COLUMN "computer_kind" text DEFAULT 'team' NOT NULL;--> statement-breakpoint
ALTER TABLE "computer" ADD COLUMN "image_id" text;--> statement-breakpoint
ALTER TABLE "computer" ADD COLUMN "ram_mb" integer;--> statement-breakpoint
ALTER TABLE "computer" ADD COLUMN "stopped_reason" text;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_private_bot_uidx" ON "computer" USING btree ("bot_id") WHERE "computer"."kind" = 'private';