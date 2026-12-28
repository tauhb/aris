-- Đổi slug thư mục tệp sang tiếng Anh (docs/ke-hoach-doi-ten-dinh-danh.md mục 2.5). Ràng buộc viết tay, không nằm trong schema drizzle (xem 0093).
ALTER TABLE "file" DROP CONSTRAINT IF EXISTS "file_folder_chk";
--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT IF EXISTS "file_owner_chk";
--> statement-breakpoint
UPDATE "file" SET "folder" = CASE "folder" WHEN 'cho-khach' THEN 'guest-docs' WHEN 'tu-khach' THEN 'guest-uploads' WHEN 'trang-app' THEN 'app-page' WHEN 'bang' THEN 'table' END
WHERE "folder" IN ('cho-khach', 'tu-khach', 'trang-app', 'bang');
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_folder_chk" CHECK ("file"."folder" IS NULL OR "file"."folder" IN ('guest-docs', 'guest-uploads', 'app-page', 'table'));
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_owner_chk" CHECK ("file"."bot_id" is not null or coalesce("file"."folder", '') = 'table');
