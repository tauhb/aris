ALTER TABLE "channel" DROP CONSTRAINT "channel_kind_chk";--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "public_key" text;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "allowed_origins" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "widget" jsonb;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "contact_info" jsonb;--> statement-breakpoint
ALTER TABLE "channel_contact" ADD COLUMN "last_page" text;--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_public_key_unique" UNIQUE("public_key");--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_widget_chk" CHECK (("channel"."kind" = 'web_widget') = ("channel"."public_key" is not null));--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_kind_chk" CHECK ("channel"."kind" in ('telegram','zalo_personal','zalo_bot','slack','lark','messenger','instagram','zalo_oa','web_widget'));--> statement-breakpoint
GRANT SELECT (public_key, allowed_origins, widget) ON channel TO aris_app;
--> statement-breakpoint
GRANT SELECT (contact_info, last_page) ON channel_contact TO aris_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_widget_notify_msg() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM channel_thread t JOIN channel c ON c.id = t.channel_id WHERE t.id = NEW.thread_id AND c.kind = 'web_widget') THEN
    PERFORM pg_notify('aris_widget', NEW.thread_id);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER channel_message_widget_notify AFTER INSERT OR UPDATE ON channel_message FOR EACH ROW EXECUTE FUNCTION aris_widget_notify_msg();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_widget_notify_outbox() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE tid text;
BEGIN
  SELECT m.thread_id INTO tid FROM channel_message m JOIN channel_thread t ON t.id = m.thread_id JOIN channel c ON c.id = t.channel_id WHERE m.id = NEW.message_id AND c.kind = 'web_widget';
  IF tid IS NOT NULL THEN PERFORM pg_notify('aris_widget', tid); END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER channel_outbox_widget_notify AFTER UPDATE OF state ON channel_outbox FOR EACH ROW EXECUTE FUNCTION aris_widget_notify_outbox();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_widget_notify_thread() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM channel c WHERE c.id = NEW.channel_id AND c.kind = 'web_widget') THEN
    PERFORM pg_notify('aris_widget', NEW.id);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER channel_thread_widget_notify AFTER UPDATE OF state, staff_typing_until, turn_started_at, human_until, aris_thread_id ON channel_thread FOR EACH ROW EXECUTE FUNCTION aris_widget_notify_thread();
