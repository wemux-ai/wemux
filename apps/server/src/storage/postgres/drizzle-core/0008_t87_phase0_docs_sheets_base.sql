CREATE TABLE "base_audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"base_id" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "base_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"base_id" text NOT NULL,
	"workspace_id" text,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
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
CREATE TABLE "base_fields" (
	"id" text PRIMARY KEY NOT NULL,
	"base_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "base_records" (
	"id" text PRIMARY KEY NOT NULL,
	"base_id" text NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "base_views" (
	"id" text PRIMARY KEY NOT NULL,
	"base_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text DEFAULT 'grid' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bases" (
	"id" text PRIMARY KEY NOT NULL,
	"drive_file_id" text NOT NULL,
	"workspace_id" text,
	"title" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "bases_drive_file_id_unique" UNIQUE("drive_file_id")
);
--> statement-breakpoint
CREATE TABLE "doc_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"version" integer NOT NULL,
	"last_seq" integer NOT NULL,
	"state_base64" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "doc_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"seq" integer NOT NULL,
	"update_base64" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheet_snapshots" (
	"drive_file_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "base_audit_events_base_created_idx" ON "base_audit_events" USING btree ("base_id","created_at");--> statement-breakpoint
CREATE INDEX "base_audit_events_workspace_idx" ON "base_audit_events" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "base_confirmations_base_idx" ON "base_confirmations" USING btree ("base_id","created_at");--> statement-breakpoint
CREATE INDEX "base_confirmations_status_idx" ON "base_confirmations" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "base_fields_base_key_uq" ON "base_fields" USING btree ("base_id","key");--> statement-breakpoint
CREATE INDEX "base_fields_base_order_idx" ON "base_fields" USING btree ("base_id","sort_order");--> statement-breakpoint
CREATE INDEX "base_records_base_created_idx" ON "base_records" USING btree ("base_id","created_at");--> statement-breakpoint
CREATE INDEX "base_views_base_order_idx" ON "base_views" USING btree ("base_id","sort_order");--> statement-breakpoint
CREATE INDEX "bases_workspace_idx" ON "bases" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "bases_drive_file_idx" ON "bases" USING btree ("drive_file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_snapshots_file_version_uq" ON "doc_snapshots" USING btree ("file_id","version");--> statement-breakpoint
CREATE INDEX "doc_snapshots_file_idx" ON "doc_snapshots" USING btree ("file_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_updates_file_seq_uq" ON "doc_updates" USING btree ("file_id","seq");--> statement-breakpoint
CREATE INDEX "doc_updates_file_idx" ON "doc_updates" USING btree ("file_id","seq");--> statement-breakpoint
CREATE INDEX "sheet_snapshots_workspace_idx" ON "sheet_snapshots" USING btree ("workspace_id");