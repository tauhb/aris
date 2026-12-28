-- NC1: trạng thái nghỉ của model lưu ở máy chủ cho cả tổ chức; kết quả thử công cụ kèm thời điểm (hạn 7 ngày).
CREATE TABLE "model_rest" (
	"org_id" text NOT NULL,
	"key" text NOT NULL,
	"credential_id" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_rest_pk" PRIMARY KEY("org_id","key"),
	CONSTRAINT "model_rest_kind_chk" CHECK ("model_rest"."kind" in ('limit','auth'))
);
--> statement-breakpoint
ALTER TABLE "model_rest" ADD CONSTRAINT "model_rest_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_rest" ADD CONSTRAINT "model_rest_credential_id_model_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."model_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Chỉ systemDb đọc ghi: thu quyền mặc định của aris_app (0001 cấp cho mọi bảng mới).
REVOKE ALL ON "model_rest" FROM aris_app;--> statement-breakpoint
-- Kết quả cũ ghi lùi 6 ngày: hết hạn sau một ngày và được thử lại bằng bài mới.
UPDATE "model_credential" SET "tools_ok" = coalesce((
  SELECT jsonb_object_agg(e.k, jsonb_build_object('ok', e.v, 'at', (extract(epoch from now()) * 1000)::bigint - 6 * 86400000))
  FROM jsonb_each("tools_ok") AS e(k, v)
), '{}'::jsonb);
