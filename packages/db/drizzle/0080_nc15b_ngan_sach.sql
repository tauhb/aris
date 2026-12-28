CREATE TABLE "budget" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"scope_id" text,
	"monthly_usd" numeric(14, 6),
	"unlimited" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_amount_chk" CHECK (("budget"."unlimited" and "budget"."monthly_usd" is null and "budget"."scope" = 'user') or (not "budget"."unlimited" and "budget"."monthly_usd" is not null and "budget"."monthly_usd" > 0))
);
--> statement-breakpoint
CREATE TABLE "model_price" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"model" text NOT NULL,
	"credential_id" text,
	"input" numeric(14, 6),
	"output" numeric(14, 6),
	"cache_read" numeric(14, 6),
	"cache_write" numeric(14, 6),
	"per_thousand_chars" numeric(14, 6),
	"per_minute" numeric(14, 6),
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_month" (
	"org_id" text NOT NULL,
	"month" text NOT NULL,
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"usd" numeric(14, 6) DEFAULT '0' NOT NULL,
	"warned_80" boolean DEFAULT false NOT NULL,
	"warned_100" boolean DEFAULT false NOT NULL,
	CONSTRAINT "spend_month_org_id_month_scope_scope_id_pk" PRIMARY KEY("org_id","month","scope","scope_id")
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "cost_report" text DEFAULT 'near_limit' NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "vnd_per_usd" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "org_policy" ADD COLUMN "budget_nudge_dismissed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "end_reason" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "cost" jsonb;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "cost_usd" numeric(14, 6) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "priced" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "estimated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "budget" ADD CONSTRAINT "budget_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_price" ADD CONSTRAINT "model_price_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_month" ADD CONSTRAINT "spend_month_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_uidx" ON "budget" USING btree ("org_id","scope",coalesce("scope_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "model_price_uidx" ON "model_price" USING btree ("org_id","model",coalesce("credential_id", ''));
--> statement-breakpoint
REVOKE ALL ON model_price, budget, spend_month FROM aris_app;
--> statement-breakpoint
GRANT SELECT ON model_price TO aris_app;
--> statement-breakpoint
ALTER TABLE model_price ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_price_read ON model_price FOR SELECT USING (org_id = current_setting('app.org_id', true));
--> statement-breakpoint
ALTER TABLE budget ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE spend_month ENABLE ROW LEVEL SECURITY;
