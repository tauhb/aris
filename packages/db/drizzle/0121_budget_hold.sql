CREATE TABLE "budget_hold" (
	"call_id" text NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"run_id" text,
	"month" text NOT NULL,
	"usd" numeric(14, 6) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "budget_hold_call_id_scope_scope_id_pk" PRIMARY KEY("call_id","scope","scope_id"),
	CONSTRAINT "budget_hold_usd_chk" CHECK ("budget_hold"."usd" > 0)
);
--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "park_reason" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "park_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "budget_need_usd" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "budget_hold" ADD CONSTRAINT "budget_hold_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budget_hold_scope_idx" ON "budget_hold" USING btree ("org_id","scope","scope_id","expires_at");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_park_reason_chk" CHECK ("run"."park_reason" in ('approval','budget'));--> statement-breakpoint
ALTER TABLE budget_hold ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON budget_hold FROM aris_app;
--> statement-breakpoint
-- Ba cột đỗ vì tiền chỉ hệ thống ghi: thành viên tự đặt thì tự đánh thức hay kéo dài lượt được.
CREATE FUNCTION aris_run_park_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.park_reason IS NULL AND NEW.park_expires_at IS NULL AND NEW.budget_need_usd IS NULL THEN RETURN NEW; END IF;
  ELSIF (NEW.park_reason, NEW.park_expires_at, NEW.budget_need_usd) IS NOT DISTINCT FROM (OLD.park_reason, OLD.park_expires_at, OLD.budget_need_usd) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'permission denied: run park columns' USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
CREATE TRIGGER run_park_guard BEFORE INSERT OR UPDATE ON run FOR EACH ROW EXECUTE FUNCTION aris_run_park_guard();
