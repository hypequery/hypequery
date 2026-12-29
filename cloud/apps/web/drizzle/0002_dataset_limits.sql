CREATE TABLE "dataset_limit_grant" (
	"limit_id" text NOT NULL,
	"group_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_limit_grant_limit_id_group_id_pk" PRIMARY KEY("limit_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "dataset_limit" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"dataset_name" text NOT NULL,
	"source_tables" jsonb NOT NULL,
	"known_datasets" jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dataset_limit_grant" ADD CONSTRAINT "dataset_limit_grant_limit_id_dataset_limit_id_fk" FOREIGN KEY ("limit_id") REFERENCES "public"."dataset_limit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_limit_grant" ADD CONSTRAINT "dataset_limit_grant_group_id_member_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."member_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_limit" ADD CONSTRAINT "dataset_limit_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_limit" ADD CONSTRAINT "dataset_limit_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dataset_limit_grant_group_idx" ON "dataset_limit_grant" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dataset_limit_name_unique" ON "dataset_limit" USING btree ("project_id","dataset_name");