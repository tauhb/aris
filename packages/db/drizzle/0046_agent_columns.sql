-- Lớp driver: bot chạy bằng CLI không còn gắn với Codex. Giữ nguyên dữ liệu, bot Codex đã chọn chạy tiếp.
ALTER TABLE "bot" RENAME COLUMN "codex_computer_id" TO "agent_computer_id";--> statement-breakpoint
ALTER TABLE "bot" RENAME COLUMN "codex_model" TO "agent_model";--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "bot" RENAME CONSTRAINT "bot_codex_computer_id_computer_id_fk" TO "bot_agent_computer_id_computer_id_fk";--> statement-breakpoint
UPDATE "bot" SET "engine" = 'agent', "agent" = 'codex' WHERE "engine" = 'codex';--> statement-breakpoint
ALTER TABLE "bot_codex_session" RENAME TO "bot_agent_session";--> statement-breakpoint
ALTER TABLE "bot_agent_session" RENAME CONSTRAINT "bot_codex_session_bot_id_bot_id_fk" TO "bot_agent_session_bot_id_bot_id_fk";--> statement-breakpoint
ALTER TABLE "bot_agent_session" RENAME CONSTRAINT "bot_codex_session_org_id_organization_id_fk" TO "bot_agent_session_org_id_organization_id_fk";--> statement-breakpoint
ALTER TABLE "bot_agent_session" RENAME CONSTRAINT "bot_codex_session_pkey" TO "bot_agent_session_pkey";
