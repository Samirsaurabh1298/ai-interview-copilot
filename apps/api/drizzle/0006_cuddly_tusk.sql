CREATE TABLE "disclosure_receipts" (
	"id" varchar(128) PRIMARY KEY NOT NULL,
	"organization_id" varchar(128) NOT NULL,
	"invitation_id" varchar(128) NOT NULL,
	"session_id" varchar(128),
	"candidate_email" varchar(255) NOT NULL,
	"candidate_name" varchar(100) NOT NULL,
	"policy_version_id" varchar(128) NOT NULL,
	"disclosed_ai_mode" varchar(40) NOT NULL,
	"employer_human_review_notice" text NOT NULL,
	"employer_notice_hash" char(64) NOT NULL,
	"receipt_signature" char(64) NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retention_purge_logs" (
	"id" varchar(128) PRIMARY KEY NOT NULL,
	"organization_id" varchar(128) NOT NULL,
	"retention_days" integer NOT NULL,
	"purged_sessions_count" integer DEFAULT 0 NOT NULL,
	"cutoff_timestamp" timestamp with time zone NOT NULL,
	"triggered_by" varchar(30) DEFAULT 'scheduled_sweeper' NOT NULL,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "accommodation_multiplier" numeric(4, 2) DEFAULT '1.00' NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "accommodation_applied" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "disclosure_receipt_id" varchar(128);--> statement-breakpoint
ALTER TABLE "candidate_invitations" ADD COLUMN "accommodation_multiplier" numeric(4, 2) DEFAULT '1.00' NOT NULL;--> statement-breakpoint
ALTER TABLE "candidate_invitations" ADD COLUMN "accommodation_note" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "data_retention_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "disclosure_receipts" ADD CONSTRAINT "disclosure_receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disclosure_receipts" ADD CONSTRAINT "disclosure_receipts_invitation_id_candidate_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."candidate_invitations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_purge_logs" ADD CONSTRAINT "retention_purge_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_disclosure_receipts_org" ON "disclosure_receipts" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_disclosure_receipts_invitation" ON "disclosure_receipts" USING btree ("invitation_id");--> statement-breakpoint
CREATE INDEX "idx_disclosure_receipts_session" ON "disclosure_receipts" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "idx_retention_purge_logs_org" ON "retention_purge_logs" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_retention_purge_logs_executed" ON "retention_purge_logs" USING btree ("executed_at");