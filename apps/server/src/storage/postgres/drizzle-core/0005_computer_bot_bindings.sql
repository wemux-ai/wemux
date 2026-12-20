CREATE TABLE "computer_bot_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"computer_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"status" text NOT NULL,
	"permissions_json" jsonb NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"revoked_at" text,
	"revoked_by_user_id" text,
	"revoke_reason" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "computer_bot_bindings_active_agent_uq" ON "computer_bot_bindings" USING btree ("agent_id") WHERE "computer_bot_bindings"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "computer_bot_bindings_computer_idx" ON "computer_bot_bindings" USING btree ("computer_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "computer_bot_bindings_owner_agent_idx" ON "computer_bot_bindings" USING btree ("owner_user_id","agent_id");