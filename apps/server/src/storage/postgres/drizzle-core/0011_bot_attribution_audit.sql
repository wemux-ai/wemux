ALTER TABLE "agent_task_runs" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
ALTER TABLE "task_runs" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_sessions" ADD COLUMN "placement_json" jsonb;--> statement-breakpoint
CREATE INDEX "audit_logs_owner_bot_created_idx" ON "audit_logs" USING btree ("owner_user_id","bot_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tasks_bot_updated_idx" ON "tasks" USING btree ("bot_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "usage_events_bot_created_idx" ON "usage_events" USING btree ("bot_id","created_at" DESC NULLS LAST);