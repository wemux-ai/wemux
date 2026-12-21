CREATE TABLE "bot_runtime_policies" (
	"bot_id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"default_target_kind" text NOT NULL,
	"default_target_id" text,
	"allow_agent_choice" boolean DEFAULT false NOT NULL,
	"allowed_targets_json" jsonb,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bot_runtime_policies_owner_idx" ON "bot_runtime_policies" USING btree ("owner_user_id","updated_at" DESC NULLS LAST);