CREATE TABLE "bot_codex_session" (
	"bot_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "machine_agent" (
	"computer_id" text NOT NULL,
	"agent" text NOT NULL,
	"org_id" text NOT NULL,
	"found" boolean NOT NULL,
	"version" text,
	"account_type" text,
	"plan_type" text,
	"models" text[] DEFAULT '{}'::text[] NOT NULL,
	"rate_limits" jsonb,
	"policy_blocks" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machine_agent_computer_id_agent_pk" PRIMARY KEY("computer_id","agent")
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "engine" text DEFAULT 'dsh' NOT NULL;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "codex_computer_id" text;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "codex_model" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "billing" text DEFAULT 'metered' NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_codex_session" ADD CONSTRAINT "bot_codex_session_bot_id_bot_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_codex_session" ADD CONSTRAINT "bot_codex_session_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_agent" ADD CONSTRAINT "machine_agent_computer_id_computer_id_fk" FOREIGN KEY ("computer_id") REFERENCES "public"."computer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_agent" ADD CONSTRAINT "machine_agent_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_codex_computer_id_computer_id_fk" FOREIGN KEY ("codex_computer_id") REFERENCES "public"."computer"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE machine_agent ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE bot_codex_session ENABLE ROW LEVEL SECURITY;
