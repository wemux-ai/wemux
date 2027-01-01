CREATE TABLE "remote_mcp_oauth_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" text,
	"mcp_server_id" text,
	"name" text,
	"server_url" text NOT NULL,
	"resource" text,
	"auth_mode" text NOT NULL,
	"client_id" text,
	"client_secret_encrypted" text,
	"access_token_encrypted" text,
	"refresh_token_encrypted" text,
	"token_type" text,
	"scope" text,
	"expires_at" text,
	"authorization_server" text,
	"registration_endpoint" text,
	"metadata_json" jsonb,
	"status" text NOT NULL,
	"message" text,
	"account_label" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "remote_mcp_oauth_connections_owner_server_uq" ON "remote_mcp_oauth_connections" USING btree ("owner_user_id","server_url");--> statement-breakpoint
CREATE INDEX "idx_remote_mcp_oauth_connections_owner" ON "remote_mcp_oauth_connections" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "idx_remote_mcp_oauth_connections_workspace" ON "remote_mcp_oauth_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "idx_remote_mcp_oauth_connections_server" ON "remote_mcp_oauth_connections" USING btree ("mcp_server_id");