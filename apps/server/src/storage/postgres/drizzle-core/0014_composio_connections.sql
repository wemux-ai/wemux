CREATE TABLE "composio_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text,
	"redirect_uri" text NOT NULL,
	"token_endpoint" text NOT NULL,
	"mcp_url" text NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"refresh_token_encrypted" text,
	"token_expires_at" text,
	"scopes" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "composio_connections_user_id_key" ON "composio_connections" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "composio_connections_updated_idx" ON "composio_connections" USING btree ("updated_at");