CREATE TABLE "revoked_tokens" (
	"jti" varchar(128) PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "uniq_org_members_org_email";--> statement-breakpoint
CREATE INDEX "idx_revoked_tokens_expires" ON "revoked_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_sessions_finalizing" ON "assessment_sessions" USING btree ("status","finalizing_at");--> statement-breakpoint
CREATE INDEX "idx_magic_link_tokens_org" ON "magic_link_tokens" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_org_members_email_status" ON "organization_members" USING btree ("email","status");--> statement-breakpoint
CREATE INDEX "idx_runner_jobs_session_created" ON "runner_execution_jobs" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_org_members_org_email" ON "organization_members" USING btree ("organization_id","email") WHERE status <> 'removed';