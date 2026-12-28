CREATE TABLE "user_profile" (
	"user_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"survey" jsonb,
	"onboarded_at" timestamp with time zone,
	"intro_posted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "user_profile" ADD CONSTRAINT "user_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profile" ADD CONSTRAINT "user_profile_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;