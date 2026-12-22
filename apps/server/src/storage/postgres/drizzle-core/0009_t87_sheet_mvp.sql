CREATE TABLE "sheet_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"drive_file_id" text NOT NULL,
	"workspace_id" text,
	"version" integer NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheet_audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"file_id" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheet_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"workspace_id" text,
	"action" text NOT NULL,
	"payload_hash" text NOT NULL,
	"requested_by_type" text NOT NULL,
	"requested_by_id" text NOT NULL,
	"requested_by_agent_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" text,
	"expires_at" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sheet_versions_file_version_uq" ON "sheet_versions" USING btree ("drive_file_id","version");--> statement-breakpoint
CREATE INDEX "sheet_versions_file_idx" ON "sheet_versions" USING btree ("drive_file_id","created_at");--> statement-breakpoint
CREATE INDEX "sheet_audit_events_file_created_idx" ON "sheet_audit_events" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "sheet_audit_events_workspace_idx" ON "sheet_audit_events" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "sheet_confirmations_file_idx" ON "sheet_confirmations" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "sheet_confirmations_status_idx" ON "sheet_confirmations" USING btree ("status");