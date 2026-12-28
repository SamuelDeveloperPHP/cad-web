CREATE TABLE "discipline_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"discipline_id" uuid NOT NULL,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_disciplines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"layers" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "discipline_users" ADD CONSTRAINT "discipline_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discipline_users" ADD CONSTRAINT "discipline_users_discipline_id_project_disciplines_id_fk" FOREIGN KEY ("discipline_id") REFERENCES "public"."project_disciplines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discipline_users" ADD CONSTRAINT "discipline_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_disciplines" ADD CONSTRAINT "project_disciplines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_disciplines" ADD CONSTRAINT "project_disciplines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "discipline_users_unique" ON "discipline_users" USING btree ("discipline_id","user_id");--> statement-breakpoint
CREATE INDEX "discipline_users_user_idx" ON "discipline_users" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "project_disciplines_project_idx" ON "project_disciplines" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_disciplines_tenant_idx" ON "project_disciplines" USING btree ("tenant_id");