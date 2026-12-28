-- NC3: bí mật đăng nhập có trường mã 2 lớp (TOTP); danh sách hiện "· 2 lớp" mà không phải giải mã.
ALTER TABLE "secret" ADD COLUMN "has_totp" boolean DEFAULT false NOT NULL;
