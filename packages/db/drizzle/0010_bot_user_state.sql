CREATE TABLE "bot_user_state" (
	"user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"org_id" text NOT NULL,
	"space_id" text NOT NULL,
	"pinned_at" timestamp with time zone,
	"last_read_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bot_user_state_user_id_bot_id_pk" PRIMARY KEY("user_id","bot_id")
);
--> statement-breakpoint
ALTER TABLE "bot_user_state" ADD CONSTRAINT "bot_user_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_user_state" ADD CONSTRAINT "bot_user_state_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_user_state" ADD CONSTRAINT "bot_user_state_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;