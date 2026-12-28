CREATE TABLE "model_fallback" (
	"org_id" text NOT NULL,
	"primary_model" text NOT NULL,
	"fallback_model" text NOT NULL,
	CONSTRAINT "model_fallback_org_id_primary_model_pk" PRIMARY KEY("org_id","primary_model")
);
--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "key_hint" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "last_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "last_check_ok" boolean;--> statement-breakpoint
ALTER TABLE "model_fallback" ADD CONSTRAINT "model_fallback_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;