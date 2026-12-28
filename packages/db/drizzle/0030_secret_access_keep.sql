ALTER TABLE "secret_access" DROP CONSTRAINT "secret_access_secret_id_secret_id_fk";
--> statement-breakpoint
ALTER TABLE "secret_access" ALTER COLUMN "secret_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_access" ADD COLUMN "secret_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_access" ADD CONSTRAINT "secret_access_secret_id_secret_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."secret"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "secret_access" a SET "secret_name" = s."name" FROM "secret" s WHERE s."id" = a."secret_id";
