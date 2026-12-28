-- Cổng nội bộ của Song song đổi tên; lần chạy đang dở phải đi tiếp được.
UPDATE "workflow_step_run" SET "port" = '__join' WHERE "port" = '__gop';
