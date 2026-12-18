CREATE TABLE "document_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"workspace_id" text,
	"file_name" text NOT NULL,
	"requested_by" text NOT NULL,
	"requested_by_name" text NOT NULL,
	"approver_id" text NOT NULL,
	"approver_name" text,
	"title" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decision_comment" text,
	"decided_by" text,
	"decided_by_name" text,
	"decided_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"workspace_id" text,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"author_avatar_url" text,
	"content" text NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "document_approvals_approver_idx" ON "document_approvals" USING btree ("approver_id","status");--> statement-breakpoint
CREATE INDEX "document_approvals_requester_idx" ON "document_approvals" USING btree ("requested_by","created_at");--> statement-breakpoint
CREATE INDEX "document_approvals_file_idx" ON "document_approvals" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "document_comments_file_idx" ON "document_comments" USING btree ("file_id","created_at");