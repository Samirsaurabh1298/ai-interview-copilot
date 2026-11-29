CREATE TABLE "runner_execution_jobs" (
	"id" varchar(128) PRIMARY KEY NOT NULL,
	"session_id" varchar(128),
	"org_id" varchar(128),
	"status" varchar(20) NOT NULL,
	"payload_hash" char(64) NOT NULL,
	"result_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "idx_runner_jobs_session_status" ON "runner_execution_jobs" USING btree ("session_id","status");--> statement-breakpoint
CREATE INDEX "idx_runner_jobs_org" ON "runner_execution_jobs" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_runner_jobs_created" ON "runner_execution_jobs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_runner_active_session" ON "runner_execution_jobs" USING btree ("session_id") WHERE session_id IS NOT NULL AND status IN ('QUEUED', 'RUNNING');