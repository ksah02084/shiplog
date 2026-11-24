CREATE TABLE "run_repo_weekly" (
	"run_id" uuid NOT NULL,
	"week" date NOT NULL,
	"commits" integer DEFAULT 0 NOT NULL,
	"prs_merged" integer DEFAULT 0 NOT NULL,
	"lines_added_effective" double precision DEFAULT 0 NOT NULL,
	"lines_deleted_effective" double precision DEFAULT 0 NOT NULL,
	"issues_closed" integer DEFAULT 0 NOT NULL,
	"reviews_substantive" integer DEFAULT 0 NOT NULL,
	"contributors" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "run_repo_weekly_run_id_week_pk" PRIMARY KEY("run_id","week")
);
--> statement-breakpoint
ALTER TABLE "run_repo_weekly" ADD CONSTRAINT "run_repo_weekly_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;