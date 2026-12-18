CREATE TABLE "computer_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"computer_id" text NOT NULL,
	"session_id" text,
	"viewer_id" text,
	"lease_id" text,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"event_type" text NOT NULL,
	"surface" text,
	"metadata_json" jsonb,
	"ip" text,
	"user_agent" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "computer_control_leases" (
	"id" text PRIMARY KEY NOT NULL,
	"computer_id" text NOT NULL,
	"surface" text NOT NULL,
	"holder_kind" text,
	"holder_user_id" text,
	"holder_agent_id" text,
	"holder_connection_id" text,
	"holder_label" text,
	"epoch" integer NOT NULL,
	"acquired_at" text NOT NULL,
	"last_heartbeat_at" text NOT NULL,
	"expires_at" text NOT NULL,
	"released_at" text,
	"release_reason" text
);
--> statement-breakpoint
CREATE TABLE "computer_desktop_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"computer_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"status" text NOT NULL,
	"transport" text NOT NULL,
	"codec" text NOT NULL,
	"host_tunnel_token_hash" text NOT NULL,
	"host_tunnel_connection_id" text,
	"node_id" text,
	"host_connected_at" text,
	"host_disconnected_at" text,
	"config_json" jsonb NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"closed_at" text,
	"close_reason" text
);
--> statement-breakpoint
CREATE TABLE "computer_desktop_viewers" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"client_device_id" text,
	"client_label" text,
	"client_kind" text,
	"status" text NOT NULL,
	"viewer_token_hash" text NOT NULL,
	"viewer_token_expires_at" text,
	"connection_id" text,
	"capabilities_json" jsonb,
	"joined_at" text NOT NULL,
	"last_heartbeat_at" text,
	"left_at" text
);
--> statement-breakpoint
CREATE TABLE "computer_enrollments" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_by_auth_session_id" text,
	"expires_at" text NOT NULL,
	"consumed_at" text,
	"consumed_executor_id" text,
	"created_at" text NOT NULL,
	CONSTRAINT "computer_enrollments_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "computers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"os_version" text,
	"arch" text,
	"approval_status" text NOT NULL,
	"approval_code_hash" text,
	"approval_code_expires_at" text,
	"approval_attempts" integer DEFAULT 0 NOT NULL,
	"approved_at" text,
	"approved_by_user_id" text,
	"rejected_at" text,
	"revoked_at" text,
	"revoked_by_user_id" text,
	"revoked_reason" text,
	"access_policy_json" jsonb NOT NULL,
	"host_capabilities_json" jsonb,
	"lease_epoch" integer DEFAULT 0 NOT NULL,
	"last_seen_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "computer_audit_logs_computer_created_idx" ON "computer_audit_logs" USING btree ("computer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computer_audit_logs_actor_created_idx" ON "computer_audit_logs" USING btree ("actor_type","actor_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "computer_control_leases_active_surface_uq" ON "computer_control_leases" USING btree ("computer_id","surface") WHERE "computer_control_leases"."released_at" is null;--> statement-breakpoint
CREATE INDEX "computer_control_leases_computer_acquired_idx" ON "computer_control_leases" USING btree ("computer_id","acquired_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "computer_desktop_sessions_active_computer_uq" ON "computer_desktop_sessions" USING btree ("computer_id") WHERE "computer_desktop_sessions"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "computer_desktop_sessions_computer_idx" ON "computer_desktop_sessions" USING btree ("computer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computer_desktop_sessions_owner_idx" ON "computer_desktop_sessions" USING btree ("owner_user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computer_desktop_viewers_session_idx" ON "computer_desktop_viewers" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "computer_desktop_viewers_owner_idx" ON "computer_desktop_viewers" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "computer_enrollments_owner_idx" ON "computer_enrollments" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "computer_enrollments_expires_at_idx" ON "computer_enrollments" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "computers_owner_idx" ON "computers" USING btree ("owner_user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computers_status_idx" ON "computers" USING btree ("approval_status");