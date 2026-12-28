-- Role ứng dụng: không bypass RLS. Chỉ dùng cho dev local; production tạo role bằng script triển khai.
CREATE ROLE aris_app LOGIN PASSWORD 'aris_app' NOBYPASSRLS;
