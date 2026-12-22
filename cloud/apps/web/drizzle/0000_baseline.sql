CREATE TYPE "public"."deployment_operation_status" AS ENUM('uploading', 'validating', 'activating', 'live', 'failed');--> statement-breakpoint
CREATE TYPE "public"."gateway_credential_kind" AS ENUM('server', 'oauth');--> statement-breakpoint
CREATE TYPE "public"."organization_plan" AS ENUM('beta', 'starter', 'pro', 'self_hosted');--> statement-breakpoint
CREATE TABLE "assistant_credit_event" (
	"response_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"surface" text NOT NULL,
	"operation" text NOT NULL,
	"tenant_key" text,
	"model" text NOT NULL,
	"input_tokens" bigint NOT NULL,
	"cache_write_5m_tokens" bigint NOT NULL,
	"cache_write_1h_tokens" bigint NOT NULL,
	"cache_read_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"cost_micros" bigint NOT NULL,
	"prices_as_of" text NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_request_log" (
	"request_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"surface" text NOT NULL,
	"draft_id" text,
	"thread_id" text,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"end_user_subject_hash" text,
	"tenant_id" text,
	"model" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"model_requests" integer DEFAULT 0 NOT NULL,
	"tool_calls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" integer NOT NULL,
	"outcome" text NOT NULL,
	"error_code" text,
	"duration_ms" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assistant_sample_policy" (
	"project_id" text PRIMARY KEY NOT NULL,
	"policy_json" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_thread" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"draft_id" text,
	"handoff_draft_id" text,
	"title" text NOT NULL,
	"messages_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"turns_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"context_tokens" integer DEFAULT 0 NOT NULL,
	"compactions" integer DEFAULT 0 NOT NULL,
	"turn_started_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pinned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_thread_kind_check" CHECK ("assistant_thread"."kind" IN ('published', 'draft')),
	CONSTRAINT "assistant_thread_draft_check" CHECK (("assistant_thread"."kind" = 'draft') = ("assistant_thread"."draft_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"actor_type" text NOT NULL,
	"actor_user_id" text,
	"actor_credential_id" text,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_event_actor_type_check" CHECK ("audit_event"."actor_type" IN ('user', 'api_key', 'system'))
);
--> statement-breakpoint
CREATE TABLE "cli_authorization_code" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"hashed_code" text NOT NULL,
	"code_challenge" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"management_token" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cli_authorization_code_hashed_code_unique" UNIQUE("hashed_code")
);
--> statement-breakpoint
CREATE TABLE "cli_authorization_request" (
	"id" text PRIMARY KEY NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"state" text NOT NULL,
	"branch" text,
	"management_token" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clickhouse_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"host" text NOT NULL,
	"database" text NOT NULL,
	"databases" text[] DEFAULT '{}'::text[] NOT NULL,
	"username" text NOT NULL,
	"credentials_secret_id" text NOT NULL,
	"origin" text DEFAULT 'customer' NOT NULL,
	"unbounded_checks_consent" jsonb,
	"unbounded_checks_asked_at" timestamp with time zone,
	"max_query_seconds" integer,
	"verified_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clickhouse_connection_origin_check" CHECK ("clickhouse_connection"."origin" IN ('customer', 'upload')),
	CONSTRAINT "clickhouse_connection_max_query_seconds_check" CHECK ("clickhouse_connection"."max_query_seconds" IS NULL OR ("clickhouse_connection"."max_query_seconds" >= 30 AND "clickhouse_connection"."max_query_seconds" <= 300))
);
--> statement-breakpoint
CREATE TABLE "cloud_dashboard_theme" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"palette" text NOT NULL,
	"custom_json" jsonb,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_dashboard_theme_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_dashboard_version" (
	"dashboard_id" text NOT NULL,
	"revision" integer NOT NULL,
	"document_json" jsonb NOT NULL,
	"author" text NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_dashboard_version_dashboard_id_revision_pk" PRIMARY KEY("dashboard_id","revision")
);
--> statement-breakpoint
CREATE TABLE "cloud_dashboard" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"title" text NOT NULL,
	"document_json" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"shared_at" timestamp with time zone,
	"home_thread_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_draft_check" (
	"release_identity" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"report_json" jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connection_link" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "csv_upload" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"store_id" text NOT NULL,
	"kind" text DEFAULT 'load' NOT NULL,
	"status" text NOT NULL,
	"filename" text,
	"format" text,
	"size_bytes" bigint,
	"object_key" text,
	"as_text" boolean DEFAULT false NOT NULL,
	"mode" text DEFAULT 'new' NOT NULL,
	"target_upload_id" text,
	"table_lock_owner" text,
	"table_name" text,
	"columns" jsonb,
	"row_count" bigint,
	"error_code" text,
	"error_message" text,
	"reader_password_sha256" text,
	"reader_password_salt" text,
	"reader_secret_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"connection_synced_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"loaded_at" timestamp with time zone,
	CONSTRAINT "csv_upload_kind_check" CHECK ("csv_upload"."kind" IN ('load', 'load_into', 'drop_project')),
	CONSTRAINT "csv_upload_mode_check" CHECK (("csv_upload"."mode" = 'new' AND "csv_upload"."target_upload_id" IS NULL AND "csv_upload"."kind" <> 'load_into') OR ("csv_upload"."mode" IN ('append', 'replace') AND "csv_upload"."target_upload_id" IS NOT NULL AND "csv_upload"."kind" = 'load_into' AND "csv_upload"."table_name" IS NULL)),
	CONSTRAINT "csv_upload_status_check" CHECK ("csv_upload"."status" IN ('awaiting_upload', 'queued', 'loading', 'loaded', 'failed', 'dropping', 'dropped')),
	CONSTRAINT "csv_upload_format_check" CHECK ("csv_upload"."format" IS NULL OR "csv_upload"."format" IN ('CSV', 'TSV'))
);
--> statement-breakpoint
CREATE TABLE "customer_app_listing" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"display_name" text NOT NULL,
	"discovery_domains_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deployment_activation" (
	"revision" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"release_identity" text NOT NULL,
	"previous_revision" text,
	"previous_release_identity" text,
	"activated_at" timestamp with time zone NOT NULL,
	"published_version" integer,
	"action" text,
	"activated_by_user_id" text,
	"activated_by_credential_id" text,
	CONSTRAINT "deployment_activation_predecessor_uidx" UNIQUE NULLS NOT DISTINCT("project_id","previous_revision")
);
--> statement-breakpoint
CREATE TABLE "deployment_bundle_file" (
	"bundle_identity" text NOT NULL,
	"path" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_length" integer NOT NULL,
	"contents_base64" text NOT NULL,
	CONSTRAINT "deployment_bundle_file_bundle_identity_path_pk" PRIMARY KEY("bundle_identity","path")
);
--> statement-breakpoint
CREATE TABLE "deployment_bundle" (
	"identity" text PRIMARY KEY NOT NULL,
	"manifest_json" jsonb NOT NULL,
	"contract_json" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deployment_credential" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'manual' NOT NULL,
	"scope" text DEFAULT 'deploy:submit' NOT NULL,
	"hashed_token" text NOT NULL,
	"token_prefix" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_credential_hashed_token_unique" UNIQUE("hashed_token")
);
--> statement-breakpoint
CREATE TABLE "deployment_draft" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"base_revision" text,
	"latest_release_identity" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"auto_created" boolean DEFAULT false NOT NULL,
	CONSTRAINT "deployment_draft_source_check" CHECK ("deployment_draft"."source" IN ('code', 'chat'))
);
--> statement-breakpoint
CREATE TABLE "deployment_operation" (
	"release_identity" text PRIMARY KEY NOT NULL,
	"bundle_identity" text NOT NULL,
	"project_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_by_credential_id" text,
	"status" "deployment_operation_status" DEFAULT 'uploading' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"error_code" text,
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "deployment_release" (
	"identity" text PRIMARY KEY NOT NULL,
	"bundle_identity" text NOT NULL,
	"project_id" text NOT NULL,
	"envelope_json" jsonb NOT NULL,
	"canonical_json" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_by_credential_id" text,
	"source" text DEFAULT 'code' NOT NULL,
	"draft_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_release_source_check" CHECK ("deployment_release"."source" IN ('code', 'chat'))
);
--> statement-breakpoint
CREATE TABLE "deployment_version" (
	"project_id" text NOT NULL,
	"number" integer NOT NULL,
	"release_identity" text NOT NULL,
	"first_activation_revision" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"published_by_user_id" text,
	"published_by_credential_id" text,
	"source" text NOT NULL,
	"draft_id" text,
	"draft_name" text,
	"base_revision" text,
	CONSTRAINT "deployment_version_project_id_number_pk" PRIMARY KEY("project_id","number"),
	CONSTRAINT "deployment_version_positive_check" CHECK ("deployment_version"."number" > 0)
);
--> statement-breakpoint
CREATE TABLE "embed_analysis" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"tenant_key" text NOT NULL,
	"owner_subject" text NOT NULL,
	"title" text NOT NULL,
	"document_json" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"shared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embed_analysis_version" (
	"analysis_id" text NOT NULL,
	"revision" integer NOT NULL,
	"document_json" jsonb NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embed_analysis_version_analysis_id_revision_pk" PRIMARY KEY("analysis_id","revision")
);
--> statement-breakpoint
CREATE TABLE "embed_chat_usage" (
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"tenant_key" text NOT NULL,
	"day" date NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_creation_input_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_read_input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"weighted_tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "embed_chat_usage_project_id_tenant_key_day_pk" PRIMARY KEY("project_id","tenant_key","day")
);
--> statement-breakpoint
CREATE TABLE "embed_jwt_issuer" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"issuer" text NOT NULL,
	"audience" text NOT NULL,
	"jwks_uri" text NOT NULL,
	"algorithms_json" jsonb NOT NULL,
	"subject_claim" text DEFAULT 'sub' NOT NULL,
	"tenant_claim" text NOT NULL,
	"permission_set_claim" text,
	"default_permission_set_id" text,
	"constraints_claim" text,
	"max_token_lifetime_seconds" integer DEFAULT 3600 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embed_message_usage" (
	"project_id" text NOT NULL,
	"tenant_key" text NOT NULL,
	"owner_subject" text NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "embed_message_usage_project_id_tenant_key_owner_subject_day_pk" PRIMARY KEY("project_id","tenant_key","owner_subject","day")
);
--> statement-breakpoint
CREATE TABLE "embed_oidc_client" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"jwt_issuer_id" text NOT NULL,
	"issuer" text NOT NULL,
	"authorization_endpoint" text NOT NULL,
	"token_endpoint" text NOT NULL,
	"jwks_uri" text NOT NULL,
	"id_token_algorithms_json" jsonb NOT NULL,
	"token_endpoint_auth_method" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_json" jsonb NOT NULL,
	"scopes_json" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embed_oidc_client_auth_method_check" CHECK ("embed_oidc_client"."token_endpoint_auth_method" IN ('client_secret_basic', 'client_secret_post'))
);
--> statement-breakpoint
CREATE TABLE "embed_permission_set" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"label" text NOT NULL,
	"datasets_json" jsonb NOT NULL,
	"starter_prompts_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allow_export" boolean DEFAULT false NOT NULL,
	"show_query" boolean DEFAULT true NOT NULL,
	"model_tier" text DEFAULT 'standard' NOT NULL,
	"limits_json" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embed_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"allowed_origins_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tenant_registration" text DEFAULT 'automatic' NOT NULL,
	"access_mode" text,
	"access_credential_id" text,
	"access_completed_at" timestamp with time zone,
	"access_completed_by_user_id" text,
	"tenant_requests_per_minute" integer,
	"tenant_daily_executions" integer,
	"tenant_chat_tokens_per_month" integer,
	"all_customers_context_note" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embed_settings_tenant_registration_check" CHECK ("embed_settings"."tenant_registration" IN ('automatic', 'listed')),
	CONSTRAINT "embed_settings_access_mode_check" CHECK ("embed_settings"."access_mode" IS NULL OR "embed_settings"."access_mode" IN ('jwt', 'minted', 'backend', 'internal')),
	CONSTRAINT "embed_settings_tenant_requests_per_minute_check" CHECK ("embed_settings"."tenant_requests_per_minute" IS NULL OR "embed_settings"."tenant_requests_per_minute" BETWEEN 1 AND 1000000),
	CONSTRAINT "embed_settings_tenant_daily_executions_check" CHECK ("embed_settings"."tenant_daily_executions" IS NULL OR "embed_settings"."tenant_daily_executions" BETWEEN 1 AND 1000000),
	CONSTRAINT "embed_settings_tenant_chat_tokens_per_month_check" CHECK ("embed_settings"."tenant_chat_tokens_per_month" IS NULL OR "embed_settings"."tenant_chat_tokens_per_month" BETWEEN 1 AND 1000000000)
);
--> statement-breakpoint
CREATE TABLE "embed_tenant" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"tenant_key" text NOT NULL,
	"display_name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"first_use" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"context_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embed_thread_message" (
	"thread_id" text NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content_json" jsonb NOT NULL,
	"from_end_user" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embed_thread_message_thread_id_seq_pk" PRIMARY KEY("thread_id","seq")
);
--> statement-breakpoint
CREATE TABLE "embed_thread" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"tenant_key" text NOT NULL,
	"owner_subject" text NOT NULL,
	"access_key" text,
	"title" text NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"turn_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "encrypted_secret" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"purpose" text NOT NULL,
	"encryption_context" text,
	"key_provider" text DEFAULT 'local-aes-gcm' NOT NULL,
	"key_reference" text,
	"encrypted_data_key" text,
	"key_version" integer,
	"kms_context_version" integer,
	"iv" text NOT NULL,
	"ciphertext" text NOT NULL,
	"auth_tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "encrypted_secret_kms_context_version_check" CHECK ("encrypted_secret"."kms_context_version" IS NULL OR "encrypted_secret"."kms_context_version" IN (1, 2))
);
--> statement-breakpoint
CREATE TABLE "gateway_concurrency" (
	"key" text PRIMARY KEY NOT NULL,
	"leases" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gateway_credential" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"label" text NOT NULL,
	"kind" "gateway_credential_kind" DEFAULT 'server' NOT NULL,
	"managed_by" text,
	"tenant_authority_json" jsonb DEFAULT '{"kind":"trusted-server"}'::jsonb NOT NULL,
	"roles_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scopes_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hashed_token" text NOT NULL,
	"token_prefix" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_credential_hashed_token_unique" UNIQUE("hashed_token"),
	CONSTRAINT "gateway_credential_managed_by_check" CHECK ("gateway_credential"."managed_by" IN ('jwt-issuer', 'signing-key'))
);
--> statement-breakpoint
CREATE TABLE "gateway_daily_quota" (
	"key" text NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "gateway_daily_quota_key_day_pk" PRIMARY KEY("key","day")
);
--> statement-breakpoint
CREATE TABLE "gateway_rate_bucket" (
	"key" text PRIMARY KEY NOT NULL,
	"tat" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gateway_request_log" (
	"request_id" text PRIMARY KEY NOT NULL,
	"trace_id" text,
	"draft_id" text,
	"project_id" text NOT NULL,
	"transport" text DEFAULT 'rest' NOT NULL,
	"operation" text DEFAULT 'dataset-query' NOT NULL,
	"dataset_name" text,
	"activation_revision" text,
	"release_identity" text,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"request_body" jsonb,
	"request_body_validated" boolean DEFAULT false NOT NULL,
	"status" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"response_bytes" integer,
	"cache_status" text DEFAULT 'not-applicable' NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"tenant_id" text,
	"end_user_subject_hash" text,
	"tenant_mcp_grant_id" text,
	"outcome_category" text,
	"failure_code" text,
	"failure_detail" jsonb,
	"origin" jsonb,
	"response_rows" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "legacy_environment_binding" (
	"environment_id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_session" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"listed_activation_revision" text,
	"listed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metric_request" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"requested_by_user_id" text,
	"request" text NOT NULL,
	"thread_id" text,
	"record_id" text,
	"trace_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"resolved_by_user_id" text,
	CONSTRAINT "metric_request_resolution_check" CHECK ("metric_request"."resolution" IS NULL OR "metric_request"."resolution" IN ('drafted', 'dismissed')),
	CONSTRAINT "metric_request_resolved_check" CHECK (("metric_request"."resolved_at" IS NULL) = ("metric_request"."resolution" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_code" (
	"id" text PRIMARY KEY NOT NULL,
	"hashed_code" text NOT NULL,
	"client_id" text NOT NULL,
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"resource" text NOT NULL,
	"roles_json" jsonb NOT NULL,
	"scopes_json" jsonb NOT NULL,
	"tenants_json" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_authorization_code_hashed_code_unique" UNIQUE("hashed_code")
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_request" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"state" text,
	"resource" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_name" text NOT NULL,
	"redirect_uris_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"resource" text NOT NULL,
	"hashed_refresh_token" text NOT NULL,
	"previous_hashed_refresh_token" text,
	"refresh_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_grant_credential_id_unique" UNIQUE("credential_id"),
	CONSTRAINT "oauth_grant_hashed_refresh_token_unique" UNIQUE("hashed_refresh_token")
);
--> statement-breakpoint
CREATE TABLE "onboarding_document_proposal" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"draft_id" text NOT NULL,
	"proposal_json" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_entry" (
	"project_id" text NOT NULL,
	"id" text NOT NULL,
	"draft_id" text NOT NULL,
	"entry_json" jsonb NOT NULL,
	CONSTRAINT "onboarding_entry_project_id_draft_id_id_pk" PRIMARY KEY("project_id","draft_id","id")
);
--> statement-breakpoint
CREATE TABLE "onboarding_ledger_release" (
	"project_id" text NOT NULL,
	"release_identity" text NOT NULL,
	"entries_json" jsonb NOT NULL,
	CONSTRAINT "onboarding_ledger_release_project_id_release_identity_pk" PRIMARY KEY("project_id","release_identity")
);
--> statement-breakpoint
CREATE TABLE "onboarding_query_history_setting" (
	"project_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"connection_fingerprint" text NOT NULL,
	"service_accounts_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_run" (
	"project_id" text NOT NULL,
	"draft_id" text NOT NULL,
	"state_json" jsonb NOT NULL,
	CONSTRAINT "onboarding_run_project_id_draft_id_pk" PRIMARY KEY("project_id","draft_id")
);
--> statement-breakpoint
CREATE TABLE "organization_execution_month" (
	"organization_id" text NOT NULL,
	"month" date NOT NULL,
	"executions" bigint DEFAULT 0 NOT NULL,
	"overage_executions" bigint DEFAULT 0 NOT NULL,
	"included_executions" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_execution_month_organization_id_month_pk" PRIMARY KEY("organization_id","month")
);
--> statement-breakpoint
CREATE TABLE "organization_gateway_limit" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"plan" "organization_plan" DEFAULT 'beta' NOT NULL,
	"limits_json" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_subscription" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"plan" "organization_plan" DEFAULT 'beta' NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"stripe_price_id" text,
	"billing_interval" text,
	"status" text,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"current_period_end" timestamp with time zone,
	"past_due_since" timestamp with time zone,
	"trial_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_subscription_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "organization_subscription_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "organization_subscription_interval_check" CHECK ("organization_subscription"."billing_interval" IS NULL OR "organization_subscription"."billing_interval" IN ('month', 'year'))
);
--> statement-breakpoint
CREATE TABLE "project_signing_key" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"kid" text NOT NULL,
	"label" text NOT NULL,
	"public_key" text NOT NULL,
	"credential_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "project" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"slug" text NOT NULL,
	"protocol_name" text NOT NULL,
	"managed_by" text,
	"onboarding_preference" jsonb,
	"shared_datasets" jsonb,
	"endpoint_slug" text DEFAULT ('project-' || replace(gen_random_uuid()::text, '-', '')) NOT NULL,
	"current_revision" text,
	"published_version_counter" integer DEFAULT 0 NOT NULL,
	"dashboard_cache_seconds" integer,
	"name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_protocol_name_unique" UNIQUE("protocol_name"),
	CONSTRAINT "project_published_version_counter_check" CHECK ("project"."published_version_counter" >= 0),
	CONSTRAINT "project_managed_by_check" CHECK ("project"."managed_by" IN ('chat', 'code')),
	CONSTRAINT "project_dashboard_cache_seconds_check" CHECK ("project"."dashboard_cache_seconds" IS NULL OR ("project"."dashboard_cache_seconds" >= 0 AND "project"."dashboard_cache_seconds" <= 86400))
);
--> statement-breakpoint
CREATE TABLE "semantic_chat_usage" (
	"organization_id" text NOT NULL,
	"day" date NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "semantic_chat_usage_organization_id_day_pk" PRIMARY KEY("organization_id","day")
);
--> statement-breakpoint
CREATE TABLE "semantic_draft" (
	"project_id" text NOT NULL,
	"contract_json" jsonb NOT NULL,
	"schema_json" jsonb NOT NULL,
	"setup_answers_json" jsonb,
	"business_profile_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"onboarding_resolutions_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"onboarding_entry_ids_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"deployment_draft_id" text PRIMARY KEY NOT NULL,
	"created_by_user_id" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_webhook_event" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"organization_id" text,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_mcp_authorization" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"stage" text NOT NULL,
	"audience" text DEFAULT 'customer_origin' NOT NULL,
	"client_id" text NOT NULL,
	"client_name" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"client_state" text,
	"code_challenge" text NOT NULL,
	"browser_binding_hash" text NOT NULL,
	"upstream_state_hash" text,
	"code_hash" text,
	"subject" text,
	"subject_label" text,
	"tenant_key" text,
	"permission_set_id" text,
	"constraints_json" jsonb,
	"upstream_refresh_token_json" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_mcp_authorization_upstream_state_hash_unique" UNIQUE("upstream_state_hash"),
	CONSTRAINT "tenant_mcp_authorization_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "tenant_mcp_authorization_stage_check" CHECK ("tenant_mcp_authorization"."stage" IN ('handoff', 'consent', 'upstream', 'callback', 'code', 'done')),
	CONSTRAINT "tenant_mcp_authorization_audience_check" CHECK ("tenant_mcp_authorization"."audience" IN ('customer_origin', 'app'))
);
--> statement-breakpoint
CREATE TABLE "tenant_mcp_client" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"client_name" text NOT NULL,
	"redirect_uris_json" jsonb NOT NULL,
	"token_endpoint_auth_method" text NOT NULL,
	"hashed_secret" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_mcp_client_auth_method_check" CHECK ("tenant_mcp_client"."token_endpoint_auth_method" IN ('none', 'client_secret_basic', 'client_secret_post'))
);
--> statement-breakpoint
CREATE TABLE "tenant_mcp_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"oidc_client_id" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"subject_label" text,
	"tenant_key" text NOT NULL,
	"permission_set_id" text NOT NULL,
	"constraints_json" jsonb NOT NULL,
	"client_id" text NOT NULL,
	"client_name" text NOT NULL,
	"audience" text DEFAULT 'customer_origin' NOT NULL,
	"upstream_refresh_token_json" jsonb,
	"authenticated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "tenant_mcp_grant_audience_check" CHECK ("tenant_mcp_grant"."audience" IN ('customer_origin', 'app'))
);
--> statement-breakpoint
CREATE TABLE "tenant_mcp_token" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"family_id" text NOT NULL,
	"kind" text NOT NULL,
	"hashed_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"rotated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_mcp_token_hashed_token_unique" UNIQUE("hashed_token"),
	CONSTRAINT "tenant_mcp_token_kind_check" CHECK ("tenant_mcp_token"."kind" IN ('access', 'refresh'))
);
--> statement-breakpoint
CREATE TABLE "upload_store" (
	"id" text PRIMARY KEY NOT NULL,
	"host" text NOT NULL,
	"region" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"max_databases" integer DEFAULT 1000 NOT NULL,
	"max_tables" integer DEFAULT 5000 NOT NULL,
	"max_bytes" bigint NOT NULL,
	"database_count" integer DEFAULT 0 NOT NULL,
	"table_count" integer DEFAULT 0 NOT NULL,
	"bytes_used" bigint DEFAULT 0 NOT NULL,
	"capacity_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_store_status_check" CHECK ("upload_store"."status" IN ('open', 'full', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "usage_meter_event" (
	"request_id" text PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"transport" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"tenant_key" text,
	"subject_hash" text
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"scopes" text[] NOT NULL,
	"tenants" text[] NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_o_auth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[] DEFAULT '{}',
	"user_id" text,
	"created_at" timestamp,
	"updated_at" timestamp,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "mcp_o_auth_client_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"resource" text NOT NULL,
	"project_id" text NOT NULL,
	"roles" text[] NOT NULL,
	"scopes" text[] NOT NULL,
	"tenants" text[] NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"revoked" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_access_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "oauth_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"revoked" timestamp,
	"rotated_at" timestamp,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp,
	"auth_time" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp,
	"updated_at" timestamp,
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
CREATE TABLE "cli_device_authorization" (
	"id" text PRIMARY KEY NOT NULL,
	"hashed_device_code" text NOT NULL,
	"hashed_user_code" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_project" text,
	"requested_capabilities" text[],
	"interval_seconds" integer DEFAULT 5 NOT NULL,
	"last_polled_at" timestamp with time zone,
	"user_id" text,
	"organization_id" text,
	"project_id" text,
	"project_limited" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cli_device_authorization_status_check" CHECK ("cli_device_authorization"."status" IN ('pending', 'approved', 'denied', 'consumed'))
);
--> statement-breakpoint
CREATE TABLE "management_token" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"label" text NOT NULL,
	"created_via" text NOT NULL,
	"capabilities" text[],
	"hashed_token" text NOT NULL,
	"token_prefix" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "management_token_created_via_check" CHECK ("management_token"."created_via" IN ('cli', 'device', 'eval'))
);
--> statement-breakpoint
CREATE TABLE "agent_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"surface" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"tenant_key" text,
	"subject_hash" text,
	"kind" text NOT NULL,
	"severity" text,
	"summary" text NOT NULL,
	"details" text,
	"attempted" text,
	"expected" text,
	"tool" text,
	"error_code" text,
	"client" text,
	"context_json" jsonb,
	"request_id" text NOT NULL,
	"cluster_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_feedback_surface_check" CHECK ("agent_feedback"."surface" IN ('v1', 'connector', 'project_mcp', 'draft_mcp', 'cloud_ui')),
	CONSTRAINT "agent_feedback_actor_kind_check" CHECK ("agent_feedback"."actor_kind" IN ('member', 'credential', 'customer')),
	CONSTRAINT "agent_feedback_customer_check" CHECK ("agent_feedback"."actor_kind" <> 'customer' OR ("agent_feedback"."project_id" IS NOT NULL AND "agent_feedback"."subject_hash" IS NOT NULL AND "agent_feedback"."actor_id" IS NULL)),
	CONSTRAINT "agent_feedback_kind_check" CHECK ("agent_feedback"."kind" IN ('bug', 'confusing', 'missing', 'wrong_result', 'other')),
	CONSTRAINT "agent_feedback_severity_check" CHECK ("agent_feedback"."severity" IS NULL OR "agent_feedback"."severity" IN ('low', 'medium', 'high'))
);
--> statement-breakpoint
CREATE TABLE "agent_feedback_cluster" (
	"id" text PRIMARY KEY NOT NULL,
	"group_key" text NOT NULL,
	"surface" text NOT NULL,
	"tool" text,
	"error_code" text,
	"title" text NOT NULL,
	"signature" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_turn_event" (
	"record_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"answer_id" text,
	"actor_id" text,
	"body" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_turn_event_record_id_seq_pk" PRIMARY KEY("record_id","seq")
);
--> statement-breakpoint
CREATE TABLE "chat_turn_record" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"thread_id" text,
	"embed_thread_id" text,
	"turn_index" integer NOT NULL,
	"surface" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"end_user_subject_hash" text,
	"tenant_id" text,
	"assistant_request_id" text,
	"release_identity" text,
	"activation_revision" text,
	"draft_id" text,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outcome" text,
	"error_code" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"credit_micros" bigint DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "chat_turn_record_surface_check" CHECK ("chat_turn_record"."surface" IN ('draft', 'published', 'embed')),
	CONSTRAINT "chat_turn_record_actor_kind_check" CHECK ("chat_turn_record"."actor_kind" IN ('member', 'end-user'))
);
--> statement-breakpoint
CREATE TABLE "answer_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"number" integer NOT NULL,
	"record_id" text,
	"answer_id" text NOT NULL,
	"tenant_id" text,
	"author_user_id" text,
	"kind" text NOT NULL,
	"node_id" text,
	"text" text,
	"summary" jsonb,
	"diagnosis" jsonb,
	"trace" jsonb,
	"corrected_query" jsonb,
	"fix" jsonb,
	"origin" text DEFAULT 'feedback' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"draft_id" text,
	"draft_name" text,
	"released_in" integer,
	"verified_answer_id" text,
	"shared_at" timestamp with time zone,
	"closed_by_user_id" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_feedback_status_check" CHECK ("answer_feedback"."status" IN ('open', 'previewed', 'inDraft', 'released', 'noChange', 'dismissed')),
	CONSTRAINT "answer_feedback_origin_check" CHECK ("answer_feedback"."origin" IN ('feedback', 'diagnosis', 'team', 'staged')),
	CONSTRAINT "answer_feedback_kind_check" CHECK ("answer_feedback"."kind" IN ('thumbs-up', 'thumbs-down', 'flag', 'correction'))
);
--> statement-breakpoint
CREATE TABLE "verified_answer" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"question" text NOT NULL,
	"normalised_question" text NOT NULL,
	"dataset" text NOT NULL,
	"query" jsonb NOT NULL,
	"interpretation" jsonb NOT NULL,
	"source" jsonb NOT NULL,
	"as_of" date NOT NULL,
	"release_identity" text,
	"status" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_by_user_id" text,
	"removed_at" timestamp with time zone,
	CONSTRAINT "verified_answer_status_check" CHECK ("verified_answer"."status" IN ('active', 'pending-release', 'stale', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "project_activation_event" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"milestone" text NOT NULL,
	"source" text NOT NULL,
	"event_key" text NOT NULL,
	"release_identity" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_activation_event_milestone_check" CHECK ("project_activation_event"."milestone" IN ('published_first_release', 'cloud_first_query_succeeded', 'mcp_client_initialized', 'mcp_first_tool_succeeded', 'rest_first_request_succeeded', 'sdk_first_request_succeeded', 'customer_access_configured', 'test_customer_query_succeeded', 'brand_saved', 'slack_connect_requested', 'feedback_submitted')),
	CONSTRAINT "project_activation_event_source_check" CHECK ("project_activation_event"."source" IN ('publication', 'cloud_chat', 'mcp', 'gateway', 'settings', 'support', 'feedback')),
	CONSTRAINT "project_activation_event_key_check" CHECK (length("project_activation_event"."event_key") = 64)
);
--> statement-breakpoint
CREATE TABLE "instance_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduled_job" (
	"name" text PRIMARY KEY NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"leased_until" timestamp with time zone,
	"last_started_at" timestamp with time zone,
	"last_finished_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
-- Foreign keys are added in the order the old migration history created them.
-- Postgres fires ON DELETE CASCADE triggers in creation order, and deleting an
-- organization depends on that order (project cascades must run before
-- encrypted_secret, which clickhouse_connection references without a cascade).
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_activation" ADD CONSTRAINT "deployment_activation_release_identity_deployment_release_identity_fk" FOREIGN KEY ("release_identity") REFERENCES "public"."deployment_release"("identity") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_bundle_file" ADD CONSTRAINT "deployment_bundle_file_bundle_identity_deployment_bundle_identity_fk" FOREIGN KEY ("bundle_identity") REFERENCES "public"."deployment_bundle"("identity") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_release" ADD CONSTRAINT "deployment_release_bundle_identity_deployment_bundle_identity_fk" FOREIGN KEY ("bundle_identity") REFERENCES "public"."deployment_bundle"("identity") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_release" ADD CONSTRAINT "deployment_release_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clickhouse_connection" ADD CONSTRAINT "clickhouse_connection_credentials_secret_id_encrypted_secret_id_fk" FOREIGN KEY ("credentials_secret_id") REFERENCES "public"."encrypted_secret"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "encrypted_secret" ADD CONSTRAINT "encrypted_secret_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_credential" ADD CONSTRAINT "deployment_credential_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_release" ADD CONSTRAINT "deployment_release_created_by_credential_id_deployment_credential_id_fk" FOREIGN KEY ("created_by_credential_id") REFERENCES "public"."deployment_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_credential" ADD CONSTRAINT "gateway_credential_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_authorization_code" ADD CONSTRAINT "cli_authorization_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_operation" ADD CONSTRAINT "deployment_operation_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_operation" ADD CONSTRAINT "deployment_operation_created_by_credential_id_deployment_credential_id_fk" FOREIGN KEY ("created_by_credential_id") REFERENCES "public"."deployment_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_code" ADD CONSTRAINT "oauth_authorization_code_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_code" ADD CONSTRAINT "oauth_authorization_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_request" ADD CONSTRAINT "oauth_authorization_request_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_credential_id_gateway_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."gateway_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_gateway_limit" ADD CONSTRAINT "organization_gateway_limit_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_o_auth_client" ADD CONSTRAINT "mcp_o_auth_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grant" ADD CONSTRAINT "mcp_oauth_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grant" ADD CONSTRAINT "mcp_oauth_grant_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."oauth_refresh_token"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resource_id_oauth_resource_identifier_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."oauth_resource"("identifier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_chat_usage" ADD CONSTRAINT "semantic_chat_usage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_draft" ADD CONSTRAINT "semantic_draft_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_draft" ADD CONSTRAINT "deployment_draft_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_draft" ADD CONSTRAINT "deployment_draft_latest_release_identity_deployment_release_identity_fk" FOREIGN KEY ("latest_release_identity") REFERENCES "public"."deployment_release"("identity") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_draft" ADD CONSTRAINT "deployment_draft_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_draft" ADD CONSTRAINT "semantic_draft_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_draft" ADD CONSTRAINT "semantic_draft_deployment_draft_id_deployment_draft_id_fk" FOREIGN KEY ("deployment_draft_id") REFERENCES "public"."deployment_draft"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_version" ADD CONSTRAINT "deployment_version_release_identity_deployment_release_identity_fk" FOREIGN KEY ("release_identity") REFERENCES "public"."deployment_release"("identity") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_version" ADD CONSTRAINT "deployment_version_first_activation_revision_deployment_activation_revision_fk" FOREIGN KEY ("first_activation_revision") REFERENCES "public"."deployment_activation"("revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_version" ADD CONSTRAINT "deployment_version_published_by_user_id_user_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_version" ADD CONSTRAINT "deployment_version_published_by_credential_id_deployment_credential_id_fk" FOREIGN KEY ("published_by_credential_id") REFERENCES "public"."deployment_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_activation" ADD CONSTRAINT "deployment_activation_activated_by_user_id_user_id_fk" FOREIGN KEY ("activated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_activation" ADD CONSTRAINT "deployment_activation_activated_by_credential_id_deployment_credential_id_fk" FOREIGN KEY ("activated_by_credential_id") REFERENCES "public"."deployment_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_authorization_code" ADD CONSTRAINT "cli_authorization_code_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clickhouse_connection" ADD CONSTRAINT "clickhouse_connection_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_activation" ADD CONSTRAINT "deployment_activation_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_credential" ADD CONSTRAINT "deployment_credential_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_operation" ADD CONSTRAINT "deployment_operation_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_release" ADD CONSTRAINT "deployment_release_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_version" ADD CONSTRAINT "deployment_version_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_credential" ADD CONSTRAINT "gateway_credential_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_request_log" ADD CONSTRAINT "gateway_request_log_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_session" ADD CONSTRAINT "mcp_session_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_code" ADD CONSTRAINT "oauth_authorization_code_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_draft" ADD CONSTRAINT "semantic_draft_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grant" ADD CONSTRAINT "mcp_oauth_grant_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_permission_set" ADD CONSTRAINT "embed_permission_set_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_tenant" ADD CONSTRAINT "embed_tenant_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_jwt_issuer" ADD CONSTRAINT "embed_jwt_issuer_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_jwt_issuer" ADD CONSTRAINT "embed_jwt_issuer_credential_id_gateway_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."gateway_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_jwt_issuer" ADD CONSTRAINT "embed_jwt_issuer_default_permission_set_id_embed_permission_set_id_fk" FOREIGN KEY ("default_permission_set_id") REFERENCES "public"."embed_permission_set"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_analysis" ADD CONSTRAINT "embed_analysis_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_analysis_version" ADD CONSTRAINT "embed_analysis_version_analysis_id_embed_analysis_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."embed_analysis"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_thread_message" ADD CONSTRAINT "embed_thread_message_thread_id_embed_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."embed_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_thread" ADD CONSTRAINT "embed_thread_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_settings" ADD CONSTRAINT "embed_settings_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_thread" ADD CONSTRAINT "assistant_thread_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_thread" ADD CONSTRAINT "assistant_thread_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_thread" ADD CONSTRAINT "assistant_thread_draft_id_deployment_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."deployment_draft"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_thread" ADD CONSTRAINT "assistant_thread_handoff_draft_id_deployment_draft_id_fk" FOREIGN KEY ("handoff_draft_id") REFERENCES "public"."deployment_draft"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_sample_policy" ADD CONSTRAINT "assistant_sample_policy_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_ledger_release" ADD CONSTRAINT "onboarding_ledger_release_release_identity_deployment_release_identity_fk" FOREIGN KEY ("release_identity") REFERENCES "public"."deployment_release"("identity") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_document_proposal" ADD CONSTRAINT "onboarding_document_proposal_draft_id_deployment_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."deployment_draft"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_run" ADD CONSTRAINT "onboarding_run_draft_id_deployment_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."deployment_draft"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard_theme" ADD CONSTRAINT "cloud_dashboard_theme_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard_theme" ADD CONSTRAINT "cloud_dashboard_theme_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard_version" ADD CONSTRAINT "cloud_dashboard_version_dashboard_id_cloud_dashboard_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."cloud_dashboard"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard_version" ADD CONSTRAINT "cloud_dashboard_version_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard" ADD CONSTRAINT "cloud_dashboard_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard" ADD CONSTRAINT "cloud_dashboard_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard" ADD CONSTRAINT "cloud_dashboard_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_settings" ADD CONSTRAINT "embed_settings_access_credential_id_gateway_credential_id_fk" FOREIGN KEY ("access_credential_id") REFERENCES "public"."gateway_credential"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_settings" ADD CONSTRAINT "embed_settings_access_completed_by_user_id_user_id_fk" FOREIGN KEY ("access_completed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_oidc_client" ADD CONSTRAINT "embed_oidc_client_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_oidc_client" ADD CONSTRAINT "embed_oidc_client_jwt_issuer_id_embed_jwt_issuer_id_fk" FOREIGN KEY ("jwt_issuer_id") REFERENCES "public"."embed_jwt_issuer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_grant" ADD CONSTRAINT "tenant_mcp_grant_oidc_client_id_embed_oidc_client_id_fk" FOREIGN KEY ("oidc_client_id") REFERENCES "public"."embed_oidc_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_grant" ADD CONSTRAINT "tenant_mcp_grant_permission_set_id_embed_permission_set_id_fk" FOREIGN KEY ("permission_set_id") REFERENCES "public"."embed_permission_set"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_token" ADD CONSTRAINT "tenant_mcp_token_grant_id_tenant_mcp_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."tenant_mcp_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_draft_check" ADD CONSTRAINT "code_draft_check_release_identity_deployment_release_identity_fk" FOREIGN KEY ("release_identity") REFERENCES "public"."deployment_release"("identity") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_grant" ADD CONSTRAINT "connector_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_grant" ADD CONSTRAINT "connector_grant_client_id_mcp_o_auth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_o_auth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_grant" ADD CONSTRAINT "connector_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_link" ADD CONSTRAINT "connection_link_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_link" ADD CONSTRAINT "connection_link_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_link" ADD CONSTRAINT "connection_link_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_draft_check" ADD CONSTRAINT "code_draft_check_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embed_message_usage" ADD CONSTRAINT "embed_message_usage_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_document_proposal" ADD CONSTRAINT "onboarding_document_proposal_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_entry" ADD CONSTRAINT "onboarding_entry_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_ledger_release" ADD CONSTRAINT "onboarding_ledger_release_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_run" ADD CONSTRAINT "onboarding_run_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_authorization" ADD CONSTRAINT "tenant_mcp_authorization_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_client" ADD CONSTRAINT "tenant_mcp_client_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_mcp_grant" ADD CONSTRAINT "tenant_mcp_grant_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_query_history_setting" ADD CONSTRAINT "onboarding_query_history_setting_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_environment_binding" ADD CONSTRAINT "legacy_environment_binding_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "management_token" ADD CONSTRAINT "management_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "management_token" ADD CONSTRAINT "management_token_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "management_token" ADD CONSTRAINT "management_token_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_device_authorization" ADD CONSTRAINT "cli_device_authorization_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_device_authorization" ADD CONSTRAINT "cli_device_authorization_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_device_authorization" ADD CONSTRAINT "cli_device_authorization_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_signing_key" ADD CONSTRAINT "project_signing_key_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_signing_key" ADD CONSTRAINT "project_signing_key_credential_id_gateway_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."gateway_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_signing_key" ADD CONSTRAINT "project_signing_key_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_cluster_id_agent_feedback_cluster_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "public"."agent_feedback_cluster"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_app_listing" ADD CONSTRAINT "customer_app_listing_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_request" ADD CONSTRAINT "metric_request_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_request" ADD CONSTRAINT "metric_request_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_request" ADD CONSTRAINT "metric_request_thread_id_assistant_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."assistant_thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_request" ADD CONSTRAINT "metric_request_resolved_by_user_id_user_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard" ADD CONSTRAINT "cloud_dashboard_home_thread_id_assistant_thread_id_fk" FOREIGN KEY ("home_thread_id") REFERENCES "public"."assistant_thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_subscription" ADD CONSTRAINT "organization_subscription_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_webhook_event" ADD CONSTRAINT "stripe_webhook_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_request_log" ADD CONSTRAINT "assistant_request_log_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_request_log" ADD CONSTRAINT "assistant_request_log_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "csv_upload" ADD CONSTRAINT "csv_upload_store_id_upload_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."upload_store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "csv_upload" ADD CONSTRAINT "csv_upload_reader_secret_id_encrypted_secret_id_fk" FOREIGN KEY ("reader_secret_id") REFERENCES "public"."encrypted_secret"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn_event" ADD CONSTRAINT "chat_turn_event_record_id_chat_turn_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."chat_turn_record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn_record" ADD CONSTRAINT "chat_turn_record_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn_record" ADD CONSTRAINT "chat_turn_record_thread_id_assistant_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."assistant_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn_record" ADD CONSTRAINT "chat_turn_record_embed_thread_id_embed_thread_id_fk" FOREIGN KEY ("embed_thread_id") REFERENCES "public"."embed_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_record_id_chat_turn_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."chat_turn_record"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_verified_answer_id_verified_answer_id_fk" FOREIGN KEY ("verified_answer_id") REFERENCES "public"."verified_answer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_answer" ADD CONSTRAINT "verified_answer_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_answer" ADD CONSTRAINT "verified_answer_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_answer" ADD CONSTRAINT "verified_answer_removed_by_user_id_user_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_closed_by_user_id_user_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_activation_event" ADD CONSTRAINT "project_activation_event_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_credit_event_org_created_idx" ON "assistant_credit_event" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "assistant_request_log_project_started_idx" ON "assistant_request_log" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "assistant_request_log_project_surface_started_idx" ON "assistant_request_log" USING btree ("project_id","surface","started_at");--> statement-breakpoint
CREATE INDEX "assistant_thread_owner_idx" ON "assistant_thread" USING btree ("project_id","user_id","kind","last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_thread_draft_user_uidx" ON "assistant_thread" USING btree ("draft_id","user_id") WHERE "assistant_thread"."kind" = 'draft';--> statement-breakpoint
CREATE INDEX "audit_event_organization_created_idx" ON "audit_event" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cli_authorization_code_project_id_idx" ON "cli_authorization_code" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "cli_authorization_code_expires_at_idx" ON "cli_authorization_code" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "cli_authorization_request_expires_at_idx" ON "cli_authorization_request" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "clickhouse_connection_project_id_uidx" ON "clickhouse_connection" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clickhouse_connection_credentials_secret_id_uidx" ON "clickhouse_connection" USING btree ("credentials_secret_id");--> statement-breakpoint
CREATE INDEX "cloud_dashboard_project_idx" ON "cloud_dashboard" USING btree ("project_id","updated_at");--> statement-breakpoint
CREATE INDEX "code_draft_check_project_id_idx" ON "code_draft_check" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "connection_link_project_idx" ON "connection_link" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "csv_upload_project_created_idx" ON "csv_upload" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "csv_upload_organization_created_idx" ON "csv_upload" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "csv_upload_pending_idx" ON "csv_upload" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "csv_upload_target_idx" ON "csv_upload" USING btree ("target_upload_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_app_listing_project_uidx" ON "customer_app_listing" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "customer_app_listing_name_idx" ON "customer_app_listing" USING btree (lower("display_name") text_pattern_ops);--> statement-breakpoint
CREATE INDEX "customer_app_listing_domains_idx" ON "customer_app_listing" USING gin ("discovery_domains_json");--> statement-breakpoint
CREATE INDEX "deployment_activation_project_time_idx" ON "deployment_activation" USING btree ("project_id","activated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_credential_hashed_token_uidx" ON "deployment_credential" USING btree ("hashed_token");--> statement-breakpoint
CREATE INDEX "deployment_credential_project_id_idx" ON "deployment_credential" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_draft_project_name_uidx" ON "deployment_draft" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_draft_auto_created_uidx" ON "deployment_draft" USING btree ("project_id","created_by_user_id") WHERE "deployment_draft"."auto_created" AND "deployment_draft"."archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "deployment_draft_project_id_idx" ON "deployment_draft" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "deployment_operation_project_started_idx" ON "deployment_operation" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "deployment_operation_project_status_idx" ON "deployment_operation" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "deployment_release_project_id_idx" ON "deployment_release" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "deployment_release_bundle_identity_idx" ON "deployment_release" USING btree ("bundle_identity");--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_version_first_activation_uidx" ON "deployment_version" USING btree ("first_activation_revision");--> statement-breakpoint
CREATE INDEX "embed_analysis_owner_idx" ON "embed_analysis" USING btree ("project_id","tenant_key","owner_subject","updated_at");--> statement-breakpoint
CREATE INDEX "embed_analysis_shared_idx" ON "embed_analysis" USING btree ("project_id","tenant_key","updated_at") WHERE "embed_analysis"."shared_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "embed_chat_usage_org_day_idx" ON "embed_chat_usage" USING btree ("organization_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "embed_jwt_issuer_project_uidx" ON "embed_jwt_issuer" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "embed_oidc_client_project_uidx" ON "embed_oidc_client" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "embed_permission_set_project_name_uidx" ON "embed_permission_set" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "embed_settings_project_uidx" ON "embed_settings" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "embed_tenant_project_key_uidx" ON "embed_tenant" USING btree ("project_id","tenant_key");--> statement-breakpoint
CREATE INDEX "embed_thread_owner_idx" ON "embed_thread" USING btree ("project_id","tenant_key","owner_subject","last_activity_at");--> statement-breakpoint
CREATE INDEX "encrypted_secret_organization_id_idx" ON "encrypted_secret" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "gateway_credential_project_id_idx" ON "gateway_credential" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "gateway_daily_quota_day_idx" ON "gateway_daily_quota" USING btree ("day");--> statement-breakpoint
CREATE INDEX "gateway_rate_bucket_tat_idx" ON "gateway_rate_bucket" USING btree ("tat");--> statement-breakpoint
CREATE INDEX "gateway_request_log_project_started_idx" ON "gateway_request_log" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "gateway_request_log_project_status_started_idx" ON "gateway_request_log" USING btree ("project_id","status","started_at");--> statement-breakpoint
CREATE INDEX "gateway_request_log_project_cache_started_idx" ON "gateway_request_log" USING btree ("project_id","cache_status","started_at");--> statement-breakpoint
CREATE INDEX "gateway_request_log_project_tenant_started_idx" ON "gateway_request_log" USING btree ("project_id","tenant_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_environment_binding_project_uidx" ON "legacy_environment_binding" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "mcp_session_project_id_idx" ON "mcp_session" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "metric_request_open_idx" ON "metric_request" USING btree ("project_id","resolved_at");--> statement-breakpoint
CREATE INDEX "oauth_authorization_code_expires_at_idx" ON "oauth_authorization_code" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_authorization_request_expires_at_idx" ON "oauth_authorization_request" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_grant_previous_hashed_refresh_token_idx" ON "oauth_grant" USING btree ("previous_hashed_refresh_token");--> statement-breakpoint
CREATE INDEX "onboarding_document_proposal_draft_idx" ON "onboarding_document_proposal" USING btree ("project_id","draft_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_signing_key_kid_uidx" ON "project_signing_key" USING btree ("kid");--> statement-breakpoint
CREATE INDEX "project_signing_key_project_id_idx" ON "project_signing_key" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_organization_slug_uidx" ON "project" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "project_protocol_name_uidx" ON "project" USING btree ("protocol_name");--> statement-breakpoint
CREATE INDEX "project_organization_id_idx" ON "project" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_endpoint_slug_uidx" ON "project" USING btree ("endpoint_slug");--> statement-breakpoint
CREATE INDEX "semantic_draft_project_idx" ON "semantic_draft" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "tenant_mcp_authorization_project_idx" ON "tenant_mcp_authorization" USING btree ("project_id","expires_at");--> statement-breakpoint
CREATE INDEX "tenant_mcp_client_project_idx" ON "tenant_mcp_client" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_mcp_grant_identity_uidx" ON "tenant_mcp_grant" USING btree ("project_id","issuer","subject","tenant_key","permission_set_id","client_id","audience");--> statement-breakpoint
CREATE INDEX "tenant_mcp_grant_tenant_idx" ON "tenant_mcp_grant" USING btree ("project_id","tenant_key");--> statement-breakpoint
CREATE INDEX "tenant_mcp_token_grant_idx" ON "tenant_mcp_token" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "tenant_mcp_token_family_idx" ON "tenant_mcp_token" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "usage_meter_event_org_completed_idx" ON "usage_meter_event" USING btree ("organization_id","completed_at");--> statement-breakpoint
CREATE INDEX "usage_meter_event_org_tenant_completed_idx" ON "usage_meter_event" USING btree ("organization_id","project_id","tenant_key","completed_at");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_slug_uidx" ON "organization" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_grant_user_client_uidx" ON "connector_grant" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "connector_grant_organization_idx" ON "connector_grant" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "mcpOAuthClient_userId_idx" ON "mcp_o_auth_client" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_oauth_grant_subject_target_uidx" ON "mcp_oauth_grant" USING btree ("user_id","client_id","resource");--> statement-breakpoint
CREATE INDEX "mcp_oauth_grant_project_idx" ON "mcp_oauth_grant" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_clientId_idx" ON "oauth_access_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_sessionId_idx" ON "oauth_access_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_userId_idx" ON "oauth_access_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON "oauth_access_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_refreshId_idx" ON "oauth_access_token" USING btree ("refresh_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" ON "oauth_client_resource" USING btree ("client_id","resource_id");--> statement-breakpoint
CREATE INDEX "oauthClientResource_clientId_idx" ON "oauth_client_resource" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthClientResource_resourceId_idx" ON "oauth_client_resource" USING btree ("resource_id");--> statement-breakpoint
CREATE INDEX "oauthConsent_clientId_idx" ON "oauth_consent" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthConsent_userId_idx" ON "oauth_consent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_clientId_idx" ON "oauth_refresh_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_sessionId_idx" ON "oauth_refresh_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_userId_idx" ON "oauth_refresh_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON "oauth_refresh_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cli_device_authorization_device_code_uidx" ON "cli_device_authorization" USING btree ("hashed_device_code");--> statement-breakpoint
CREATE UNIQUE INDEX "cli_device_authorization_user_code_uidx" ON "cli_device_authorization" USING btree ("hashed_user_code");--> statement-breakpoint
CREATE INDEX "cli_device_authorization_expires_at_idx" ON "cli_device_authorization" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "management_token_hashed_token_uidx" ON "management_token" USING btree ("hashed_token");--> statement-breakpoint
CREATE INDEX "management_token_user_organization_idx" ON "management_token" USING btree ("user_id","organization_id");--> statement-breakpoint
CREATE INDEX "agent_feedback_created_at_idx" ON "agent_feedback" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_feedback_organization_created_at_idx" ON "agent_feedback" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_feedback_unclustered_idx" ON "agent_feedback" USING btree ("created_at") WHERE "agent_feedback"."cluster_id" IS NULL;--> statement-breakpoint
CREATE INDEX "agent_feedback_cluster_idx" ON "agent_feedback" USING btree ("cluster_id");--> statement-breakpoint
CREATE INDEX "agent_feedback_cluster_group_key_idx" ON "agent_feedback_cluster" USING btree ("group_key","created_at");--> statement-breakpoint
CREATE INDEX "chat_turn_event_answer_idx" ON "chat_turn_event" USING btree ("answer_id");--> statement-breakpoint
CREATE INDEX "chat_turn_record_project_started_idx" ON "chat_turn_record" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "chat_turn_record_thread_turn_idx" ON "chat_turn_record" USING btree ("thread_id","turn_index");--> statement-breakpoint
CREATE INDEX "chat_turn_record_embed_thread_idx" ON "chat_turn_record" USING btree ("embed_thread_id");--> statement-breakpoint
CREATE INDEX "chat_turn_record_request_idx" ON "chat_turn_record" USING btree ("assistant_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "answer_feedback_project_number_uidx" ON "answer_feedback" USING btree ("project_id","number");--> statement-breakpoint
CREATE INDEX "answer_feedback_answer_idx" ON "answer_feedback" USING btree ("answer_id");--> statement-breakpoint
CREATE INDEX "answer_feedback_draft_idx" ON "answer_feedback" USING btree ("draft_id");--> statement-breakpoint
CREATE INDEX "verified_answer_project_status_idx" ON "verified_answer" USING btree ("project_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "project_activation_event_key_uidx" ON "project_activation_event" USING btree ("project_id","milestone","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "project_activation_event_first_uidx" ON "project_activation_event" USING btree ("project_id","milestone") WHERE "project_activation_event"."milestone" IN ('published_first_release', 'cloud_first_query_succeeded', 'mcp_client_initialized', 'mcp_first_tool_succeeded', 'rest_first_request_succeeded', 'sdk_first_request_succeeded', 'customer_access_configured', 'test_customer_query_succeeded', 'brand_saved', 'slack_connect_requested', 'feedback_submitted');--> statement-breakpoint
CREATE INDEX "project_activation_event_project_time_idx" ON "project_activation_event" USING btree ("project_id","occurred_at");--> statement-breakpoint
-- Below: what the schema can't express. A writer that didn't validate a
-- request body never stores it; the outcome row is kept.
CREATE FUNCTION "clear_unvalidated_request_log_body"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NOT NEW.request_body_validated THEN
		NEW.request_body := NULL;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "clear_unvalidated_request_log_body_before_write"
BEFORE INSERT OR UPDATE OF "request_body", "request_body_validated" ON "gateway_request_log"
FOR EACH ROW EXECUTE FUNCTION "clear_unvalidated_request_log_body"();--> statement-breakpoint
-- Feedback outlives its private chat record, but the member's free-text note
-- does not. The trigger covers explicit deletion, cap eviction and retention
-- cleanup alike.
CREATE FUNCTION "blank_answer_feedback_text_before_record_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	UPDATE "answer_feedback" SET "text" = NULL WHERE "record_id" = OLD."id";
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "chat_turn_record_blank_feedback_text"
BEFORE DELETE ON "chat_turn_record"
FOR EACH ROW EXECUTE FUNCTION "blank_answer_feedback_text_before_record_delete"();
