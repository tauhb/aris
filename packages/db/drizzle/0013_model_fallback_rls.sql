GRANT SELECT, INSERT, UPDATE, DELETE ON model_fallback TO aris_app;
--> statement-breakpoint
ALTER TABLE model_fallback ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_fallback_org ON model_fallback USING (org_id = current_setting('app.org_id', true));
