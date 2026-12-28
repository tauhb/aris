CREATE TABLE "bot_model" (
	"bot_id" text NOT NULL,
	"position" integer NOT NULL,
	"credential_id" text,
	"model_id" text NOT NULL,
	"org_id" text NOT NULL,
	CONSTRAINT "bot_model_bot_id_position_pk" PRIMARY KEY("bot_id","position")
);
--> statement-breakpoint
ALTER TABLE "bot_model" ADD CONSTRAINT "bot_model_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_model" ADD CONSTRAINT "bot_model_credential_id_model_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."model_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_model" ADD CONSTRAINT "bot_model_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;