UPDATE "computers"
SET
	"approval_status" = 'approved',
	"approved_at" = COALESCE("approved_at", "updated_at", "created_at"),
	"approved_by_user_id" = COALESCE("approved_by_user_id", "owner_user_id"),
	"approval_code_hash" = NULL,
	"approval_code_expires_at" = NULL,
	"approval_attempts" = 0,
	"access_policy_json" = jsonb_set(COALESCE("access_policy_json", '{}'::jsonb), '{allowRemoteDesktop}', 'true'::jsonb, true),
	"updated_at" = "updated_at"
WHERE "approval_status" = 'pending_approval';
