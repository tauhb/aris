ALTER TABLE "channel" ADD COLUMN "external_label" text;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_zalo_ref_uidx" ON "channel" USING btree ("kind","external_ref") WHERE "channel"."kind" = 'zalo_personal';
--> statement-breakpoint
-- GĐ 6D2: cột hiển thị số Zalo che giữa. aris_app chỉ đọc (cập nhật do apps/channels bằng systemDb).
GRANT SELECT (external_label) ON channel TO aris_app;
