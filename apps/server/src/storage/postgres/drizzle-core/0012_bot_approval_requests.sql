CREATE TABLE "computer_approval_requests" (
	"approval_id" text PRIMARY KEY NOT NULL,
	"interaction_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"computer_id" text NOT NULL,
	"session_id" text,
	"workspace_id" text,
	"workspace_session_id" text,
	"prompt_request_id" text,
	"tool_name" text NOT NULL,
	"title" text NOT NULL,
	"prompt" text,
	"reason" text NOT NULL,
	"args_summary_json" jsonb NOT NULL,
	"status" text NOT NULL,
	"resolved_by" text,
	"resolved_at" text,
	"result_json" jsonb,
	"error_json" jsonb,
	"metadata_json" jsonb,
	"expires_at" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "computer_approval_requests_interaction_uq" ON "computer_approval_requests" USING btree ("interaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_approval_requests_one_pending_per_bot_uq" ON "computer_approval_requests" USING btree ("bot_id") WHERE "computer_approval_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "computer_approval_requests_owner_bot_created_idx" ON "computer_approval_requests" USING btree ("owner_user_id","bot_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computer_approval_requests_bot_status_idx" ON "computer_approval_requests" USING btree ("bot_id","status");--> statement-breakpoint
CREATE INDEX "computer_approval_requests_computer_status_expires_idx" ON "computer_approval_requests" USING btree ("computer_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "computer_approval_requests_status_expires_idx" ON "computer_approval_requests" USING btree ("status","expires_at");