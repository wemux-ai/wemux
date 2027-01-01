CREATE TABLE "bot_runtime_events" (
	"id" text PRIMARY KEY NOT NULL,
	"occurred_at" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"surface" text NOT NULL,
	"session_id" text,
	"bot_id" text,
	"node_id" text,
	"executor_name" text,
	"request_id" text,
	"task_id" text,
	"workspace_id" text,
	"owner_user_id" text,
	"error_code" text,
	"summary" text NOT NULL,
	"metadata_json" jsonb,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bot_runtime_events_occurred_at_idx" ON "bot_runtime_events" USING btree ("occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_session_idx" ON "bot_runtime_events" USING btree ("session_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_bot_idx" ON "bot_runtime_events" USING btree ("bot_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_node_idx" ON "bot_runtime_events" USING btree ("node_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_owner_idx" ON "bot_runtime_events" USING btree ("owner_user_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_kind_idx" ON "bot_runtime_events" USING btree ("kind","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "bot_runtime_events_reason_idx" ON "bot_runtime_events" USING btree ("reason","occurred_at" DESC NULLS LAST);