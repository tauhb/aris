CREATE TABLE "computer_event" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"computer_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"run_id" text,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"data" text NOT NULL,
	"frame_file_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "computer_screen" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"computer_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"display" integer NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_active_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "vision_models" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "computer_event" ADD CONSTRAINT "computer_event_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_event" ADD CONSTRAINT "computer_event_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_event" ADD CONSTRAINT "computer_event_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_event" ADD CONSTRAINT "computer_event_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_screen" ADD CONSTRAINT "computer_screen_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_screen" ADD CONSTRAINT "computer_screen_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_screen" ADD CONSTRAINT "computer_screen_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_event_bot_seq_uidx" ON "computer_event" USING btree ("bot_id","seq");--> statement-breakpoint
CREATE INDEX "computer_event_bot_time_idx" ON "computer_event" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_screen_bot_uidx" ON "computer_screen" USING btree ("computer_id","bot_id");