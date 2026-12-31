CREATE TABLE "organization_retention" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"request_log_days" integer,
	"chat_days" integer,
	"audit_log_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_retention_request_log_check" CHECK ("request_log_days" BETWEEN 1 AND 365),
	CONSTRAINT "organization_retention_chat_check" CHECK ("chat_days" BETWEEN 1 AND 730),
	CONSTRAINT "organization_retention_audit_log_check" CHECK ("audit_log_days" BETWEEN 90 AND 3650)
);
--> statement-breakpoint
ALTER TABLE "organization_retention" ADD CONSTRAINT "organization_retention_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;