CREATE TABLE "computer" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"kind" text DEFAULT 'team' NOT NULL,
	"bot_id" text,
	"target" text DEFAULT 'sandbox' NOT NULL,
	"provider" text DEFAULT 'docker' NOT NULL,
	"state" text DEFAULT 'stopped' NOT NULL,
	"token_hash" text,
	"image" text,
	"last_active_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "computer" ADD CONSTRAINT "computer_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer" ADD CONSTRAINT "computer_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer" ADD CONSTRAINT "computer_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_team_space_uidx" ON "computer" USING btree ("space_id") WHERE "computer"."kind" = 'team';