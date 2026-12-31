CREATE TABLE "cloud_dashboard_tag" (
	"dashboard_id" text NOT NULL,
	"tag_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_dashboard_tag_dashboard_id_tag_id_pk" PRIMARY KEY("dashboard_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "dashboard_tag_grant" (
	"tag_id" text NOT NULL,
	"group_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dashboard_tag_grant_tag_id_group_id_pk" PRIMARY KEY("tag_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "dashboard_tag" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"restricted_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_group_member" (
	"group_id" text NOT NULL,
	"member_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_group_member_group_id_member_id_pk" PRIMARY KEY("group_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "member_group" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cloud_dashboard_tag" ADD CONSTRAINT "cloud_dashboard_tag_dashboard_id_cloud_dashboard_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."cloud_dashboard"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_dashboard_tag" ADD CONSTRAINT "cloud_dashboard_tag_tag_id_dashboard_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."dashboard_tag"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_tag_grant" ADD CONSTRAINT "dashboard_tag_grant_tag_id_dashboard_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."dashboard_tag"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_tag_grant" ADD CONSTRAINT "dashboard_tag_grant_group_id_member_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."member_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_tag" ADD CONSTRAINT "dashboard_tag_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_tag" ADD CONSTRAINT "dashboard_tag_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_group_member" ADD CONSTRAINT "member_group_member_group_id_member_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."member_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_group_member" ADD CONSTRAINT "member_group_member_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_group" ADD CONSTRAINT "member_group_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cloud_dashboard_tag_tag_idx" ON "cloud_dashboard_tag" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "dashboard_tag_grant_group_idx" ON "dashboard_tag_grant" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dashboard_tag_name_unique" ON "dashboard_tag" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "member_group_member_member_idx" ON "member_group_member" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_group_name_unique" ON "member_group" USING btree ("organization_id",lower("name"));