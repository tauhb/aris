ALTER TABLE "organization" ADD COLUMN "allow_personal_providers" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "model_credential" ADD COLUMN "space_id" text;--> statement-breakpoint
ALTER TABLE "model_credential" ADD CONSTRAINT "model_credential_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Nhà cung cấp riêng chỉ chủ của space cá nhân đọc được; admin xử lý qua kết nối hệ thống và không thấy khoá.
DROP POLICY model_credential_org ON model_credential;
--> statement-breakpoint
CREATE POLICY model_credential_org ON model_credential USING (
  org_id = current_setting('app.org_id', true) AND (
    space_id IS NULL OR space_id IN (
      SELECT id FROM space WHERE owner_id = current_setting('app.user_id', true) AND is_personal
    )
  )
);
