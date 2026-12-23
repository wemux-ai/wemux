CREATE TABLE "doc_audit_events" (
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
CREATE TABLE "doc_confirmations" (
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
CREATE INDEX "doc_audit_events_file_created_idx" ON "doc_audit_events" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "doc_audit_events_workspace_idx" ON "doc_audit_events" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "doc_confirmations_file_idx" ON "doc_confirmations" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "doc_confirmations_status_idx" ON "doc_confirmations" USING btree ("status");