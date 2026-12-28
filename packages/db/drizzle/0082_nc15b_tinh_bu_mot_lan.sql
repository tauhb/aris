-- NC15b: dòng sổ có sẵn lúc nâng cấp (trước NC15b) đánh dấu chờ tính bù một lần; dòng ghi sau đó mặc định false.
ALTER TABLE "usage_record" ADD COLUMN "backfill_pending" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "backfill_pending" SET DEFAULT false;--> statement-breakpoint
CREATE INDEX "usage_record_backfill_idx" ON "usage_record" USING btree ("org_id","id") WHERE backfill_pending;
