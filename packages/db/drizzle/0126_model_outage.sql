ALTER TABLE "run" DROP CONSTRAINT "run_park_reason_chk";--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outage_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outage_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outage_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outage_chain" text;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "outage_card_id" text;--> statement-breakpoint
CREATE INDEX "run_outage_idx" ON "run" USING btree ("bot_id") WHERE "run"."status" = 'parked' AND "run"."park_reason" = 'model_outage';--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_park_reason_chk" CHECK ("run"."park_reason" in ('approval','budget','model_outage'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_run_park_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'aris_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.park_reason IS NULL AND NEW.park_expires_at IS NULL AND NEW.budget_need_usd IS NULL
      AND NEW.outage_since IS NULL AND NEW.outage_retry_at IS NULL AND NEW.outage_attempts = 0 AND NEW.outage_chain IS NULL AND NEW.outage_card_id IS NULL THEN RETURN NEW; END IF;
  ELSIF (NEW.park_reason, NEW.park_expires_at, NEW.budget_need_usd, NEW.outage_since, NEW.outage_retry_at, NEW.outage_attempts, NEW.outage_chain, NEW.outage_card_id)
    IS NOT DISTINCT FROM (OLD.park_reason, OLD.park_expires_at, OLD.budget_need_usd, OLD.outage_since, OLD.outage_retry_at, OLD.outage_attempts, OLD.outage_chain, OLD.outage_card_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'permission denied: run park columns' USING ERRCODE = 'insufficient_privilege';
END $$;
