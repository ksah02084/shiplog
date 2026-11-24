CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TYPE "public"."alias_source" AS ENUM('noreply', 'noreply_legacy', 'mailmap', 'api', 'email_cache', 'unresolved');--> statement-breakpoint
CREATE TYPE "public"."area_risk" AS ENUM('none', 'single_owner', 'orphaned');--> statement-breakpoint
CREATE TYPE "public"."blame_status" AS ENUM('ok', 'timeout', 'skipped', 'error');--> statement-breakpoint
CREATE TYPE "public"."credit_role" AS ENUM('author', 'coauthor');--> statement-breakpoint
CREATE TYPE "public"."file_class" AS ENUM('source', 'test', 'docs', 'config', 'generated', 'vendored', 'lockfile', 'binary');--> statement-breakpoint
CREATE TYPE "public"."kind_source" AS ENUM('conventional_title', 'label', 'llm', 'none');--> statement-breakpoint
CREATE TYPE "public"."llm_status" AS ENUM('ok', 'invalid', 'refused', 'error');--> statement-breakpoint
CREATE TYPE "public"."module_kind" AS ENUM('root', 'manifest', 'top_level');--> statement-breakpoint
CREATE TYPE "public"."person_kind" AS ENUM('user', 'bot', 'unlinked');--> statement-breakpoint
CREATE TYPE "public"."pr_kind" AS ENUM('feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'chore', 'other');--> statement-breakpoint
CREATE TYPE "public"."pr_state" AS ENUM('open', 'closed', 'merged');--> statement-breakpoint
CREATE TYPE "public"."review_state" AS ENUM('approved', 'changes_requested', 'commented', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."run_kind" AS ENUM('full', 'incremental');--> statement-breakpoint
CREATE TYPE "public"."run_stage" AS ENUM('cloning', 'scanning_history', 'resolving_identities', 'fetching_github', 'aggregating', 'analyzing_ownership', 'summarizing');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('queued', 'running', 'ready', 'partial', 'failed', 'superseded');--> statement-breakpoint
CREATE TABLE "blame_files" (
	"repo_id" bigint NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"blame_version" text NOT NULL,
	"status" "blame_status" NOT NULL,
	"total_lines" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blame_files_repo_id_path_blob_sha_blame_version_pk" PRIMARY KEY("repo_id","path","blob_sha","blame_version"),
	CONSTRAINT "blame_files_blob_sha_check" CHECK (length("blame_files"."blob_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "blame_segments" (
	"repo_id" bigint NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"blame_version" text NOT NULL,
	"commit_sha" text NOT NULL,
	"line_count" integer NOT NULL,
	CONSTRAINT "blame_segments_pk" PRIMARY KEY("repo_id","path","blob_sha","blame_version","commit_sha"),
	CONSTRAINT "blame_segments_commit_sha_check" CHECK (length("blame_segments"."commit_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "blob_stats" (
	"repo_id" bigint NOT NULL,
	"blob_sha" text NOT NULL,
	"line_count" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"is_binary" boolean NOT NULL,
	"has_generated_marker" boolean NOT NULL,
	CONSTRAINT "blob_stats_repo_id_blob_sha_pk" PRIMARY KEY("repo_id","blob_sha"),
	CONSTRAINT "blob_stats_blob_sha_check" CHECK (length("blob_stats"."blob_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "commit_authors" (
	"repo_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"email_hmac" text NOT NULL,
	"role" "credit_role" NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "commit_authors_repo_id_sha_email_hmac_pk" PRIMARY KEY("repo_id","sha","email_hmac")
);
--> statement-breakpoint
CREATE TABLE "commits" (
	"repo_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"author_email_hmac" text NOT NULL,
	"author_name" text NOT NULL,
	"committer_email_hmac" text NOT NULL,
	"authored_at" timestamp with time zone NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	"subject" text NOT NULL,
	"conv_type" text,
	"conv_scope" text,
	"is_first_parent" boolean NOT NULL,
	"files_changed" integer NOT NULL,
	"additions_raw" integer NOT NULL,
	"deletions_raw" integer NOT NULL,
	"is_sweep" boolean NOT NULL,
	"sweep_reason" text,
	"reverts_sha" text,
	"pr_number" integer,
	"ingested_run_id" uuid NOT NULL,
	CONSTRAINT "commits_repo_id_sha_pk" PRIMARY KEY("repo_id","sha"),
	CONSTRAINT "commits_sha_check" CHECK (length("commits"."sha") in (40, 64)),
	CONSTRAINT "commits_reverts_sha_check" CHECK (length("commits"."reverts_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "email_resolutions" (
	"email_hmac" text PRIMARY KEY NOT NULL,
	"github_user_id" bigint,
	"status" text NOT NULL,
	"source" "alias_source" NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "file_changes" (
	"repo_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"path" text NOT NULL,
	"old_path" text,
	"additions" integer,
	"deletions" integer,
	"file_class" "file_class" NOT NULL,
	"is_outlier" boolean NOT NULL,
	"classifier_version" smallint NOT NULL,
	CONSTRAINT "file_changes_repo_id_sha_path_pk" PRIMARY KEY("repo_id","sha","path")
);
--> statement-breakpoint
CREATE TABLE "http_etags" (
	"key" text PRIMARY KEY NOT NULL,
	"etag" text NOT NULL,
	"last_modified" text,
	"body" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"gh_id" bigint NOT NULL,
	"title" text NOT NULL,
	"author_person_id" bigint,
	"state" text NOT NULL,
	"state_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at_gh" timestamp with time zone NOT NULL,
	"comment_count" integer NOT NULL,
	"reaction_count" integer NOT NULL,
	"participant_count" integer NOT NULL,
	"labels" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "issues_repo_id_number_pk" PRIMARY KEY("repo_id","number")
);
--> statement-breakpoint
CREATE TABLE "llm_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"subject" text NOT NULL,
	"prompt_version" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_hash" text NOT NULL,
	"status" "llm_status" NOT NULL,
	"output" jsonb,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "people_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" "person_kind" NOT NULL,
	"github_user_id" bigint,
	"login" text,
	"login_lower" text GENERATED ALWAYS AS (lower(login)) STORED,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"unlinked_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_github_user_id_key" UNIQUE("github_user_id"),
	CONSTRAINT "people_login_lower_key" UNIQUE("login_lower"),
	CONSTRAINT "people_unlinked_key_key" UNIQUE("unlinked_key"),
	CONSTRAINT "people_identity_check" CHECK ("people"."github_user_id" is not null or "people"."unlinked_key" is not null)
);
--> statement-breakpoint
CREATE TABLE "person_aliases" (
	"repo_id" bigint NOT NULL,
	"email_hmac" text NOT NULL,
	"person_id" bigint NOT NULL,
	"group_key" text NOT NULL,
	"source" "alias_source" NOT NULL,
	"display_name" text NOT NULL,
	"commit_count" integer NOT NULL,
	"sample_commit_sha" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "person_aliases_repo_id_email_hmac_pk" PRIMARY KEY("repo_id","email_hmac"),
	CONSTRAINT "person_aliases_sample_commit_sha_check" CHECK (length("person_aliases"."sample_commit_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "pr_commits" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"sha" text NOT NULL,
	"author_user_ids" bigint[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "pr_commits_repo_id_pr_number_sha_pk" PRIMARY KEY("repo_id","pr_number","sha"),
	CONSTRAINT "pr_commits_sha_check" CHECK (length("pr_commits"."sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "pr_files" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"path" text NOT NULL,
	"additions" integer NOT NULL,
	"deletions" integer NOT NULL,
	CONSTRAINT "pr_files_repo_id_pr_number_path_pk" PRIMARY KEY("repo_id","pr_number","path")
);
--> statement-breakpoint
CREATE TABLE "pr_issue_links" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"issue_number" integer NOT NULL,
	CONSTRAINT "pr_issue_links_repo_id_pr_number_issue_number_pk" PRIMARY KEY("repo_id","pr_number","issue_number")
);
--> statement-breakpoint
CREATE TABLE "pr_reviews" (
	"gh_id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"reviewer_person_id" bigint,
	"state" "review_state" NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"inline_comment_count" integer NOT NULL,
	"body_length" integer NOT NULL,
	"is_substantive" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pr_summaries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pr_summaries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"prompt_version" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_hash" text NOT NULL,
	"status" "llm_status" NOT NULL,
	"output" jsonb,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"gh_id" bigint NOT NULL,
	"node_id" text NOT NULL,
	"title" text NOT NULL,
	"body_excerpt" text,
	"state" "pr_state" NOT NULL,
	"is_draft" boolean DEFAULT false NOT NULL,
	"author_person_id" bigint,
	"merged_by_person_id" bigint,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at_gh" timestamp with time zone NOT NULL,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"merge_commit_sha" text,
	"base_ref" text NOT NULL,
	"additions" integer NOT NULL,
	"deletions" integer NOT NULL,
	"changed_files" integer NOT NULL,
	"labels" text[] DEFAULT '{}' NOT NULL,
	"conv_type" text,
	"conv_scope" text,
	"first_response_at" timestamp with time zone,
	"first_responder_person_id" bigint,
	"details_fetched_at" timestamp with time zone,
	CONSTRAINT "pull_requests_repo_id_number_pk" PRIMARY KEY("repo_id","number"),
	CONSTRAINT "pull_requests_gh_id_key" UNIQUE("gh_id"),
	CONSTRAINT "pull_requests_merge_commit_sha_check" CHECK (length("pull_requests"."merge_commit_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "repo_names" (
	"owner_lower" text NOT NULL,
	"name_lower" text NOT NULL,
	"repo_id" bigint NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "repo_names_owner_lower_name_lower_pk" PRIMARY KEY("owner_lower","name_lower")
);
--> statement-breakpoint
CREATE TABLE "repos" (
	"id" bigint PRIMARY KEY NOT NULL,
	"node_id" text NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"owner_lower" text GENERATED ALWAYS AS (lower(owner)) STORED,
	"name_lower" text GENERATED ALWAYS AS (lower(name)) STORED,
	"default_branch" text NOT NULL,
	"is_private" boolean NOT NULL,
	"is_fork" boolean NOT NULL,
	"is_archived" boolean NOT NULL,
	"description" text,
	"size_kb" integer NOT NULL,
	"primary_language" text,
	"gh_created_at" timestamp with time zone NOT NULL,
	"gh_pushed_at" timestamp with time zone,
	"current_run_id" uuid,
	"last_analyzed_sha" text,
	"prs_cursor" timestamp with time zone,
	"classifier_version" smallint,
	"sweep_version" smallint,
	"gitattributes_hash" text,
	"mailmap_hash" text,
	"blame_ignore_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repos_last_analyzed_sha_check" CHECK (length("repos"."last_analyzed_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "run_area_person_stats" (
	"run_id" uuid NOT NULL,
	"area_id" integer NOT NULL,
	"person_id" bigint NOT NULL,
	"surviving_lines" double precision NOT NULL,
	"surviving_share" real NOT NULL,
	"lines_added_effective" double precision NOT NULL,
	"lines_deleted_effective" double precision NOT NULL,
	"commits" integer NOT NULL,
	"prs_merged" integer NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	CONSTRAINT "run_area_person_stats_run_id_area_id_person_id_pk" PRIMARY KEY("run_id","area_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "run_area_person_weekly" (
	"run_id" uuid NOT NULL,
	"area_id" integer NOT NULL,
	"person_id" bigint NOT NULL,
	"week" date NOT NULL,
	"commits" integer DEFAULT 0 NOT NULL,
	"lines_added_effective" double precision DEFAULT 0 NOT NULL,
	"lines_deleted_effective" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "run_area_person_weekly_run_id_area_id_person_id_week_pk" PRIMARY KEY("run_id","area_id","person_id","week")
);
--> statement-breakpoint
CREATE TABLE "run_areas" (
	"run_id" uuid NOT NULL,
	"id" integer NOT NULL,
	"path" text NOT NULL,
	"parent_id" integer,
	"depth" smallint NOT NULL,
	"name" text NOT NULL,
	"is_module" boolean NOT NULL,
	"module_kind" "module_kind",
	"manifest" text,
	"file_count" integer NOT NULL,
	"files_by_class" jsonb NOT NULL,
	"ownership_lines" integer NOT NULL,
	"surviving_attributed_lines" double precision NOT NULL,
	"contributors" integer NOT NULL,
	"commits" integer NOT NULL,
	"lines_added_effective" double precision NOT NULL,
	"lines_deleted_effective" double precision NOT NULL,
	"first_activity_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	"bus_factor" smallint,
	"top_owner_person_id" bigint,
	"top_owner_share" real,
	"top_owner_last_active_at" timestamp with time zone,
	"risk" "area_risk" DEFAULT 'none' NOT NULL,
	"ownership_coverage" real NOT NULL,
	CONSTRAINT "run_areas_run_id_id_pk" PRIMARY KEY("run_id","id")
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "run_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"level" text NOT NULL,
	"stage" "run_stage",
	"code" text NOT NULL,
	"message" text NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "run_feature_clusters" (
	"run_id" uuid NOT NULL,
	"id" integer NOT NULL,
	"person_id" bigint,
	"area_id" integer NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"name_source" text NOT NULL,
	"pr_numbers" integer[] DEFAULT '{}' NOT NULL,
	"kind_counts" jsonb NOT NULL,
	"first_merged_at" timestamp with time zone NOT NULL,
	"last_merged_at" timestamp with time zone NOT NULL,
	CONSTRAINT "run_feature_clusters_run_id_id_pk" PRIMARY KEY("run_id","id")
);
--> statement-breakpoint
CREATE TABLE "run_files" (
	"run_id" uuid NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"file_class" "file_class" NOT NULL,
	"line_count" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"area_id" integer NOT NULL,
	"module_area_id" integer NOT NULL,
	CONSTRAINT "run_files_run_id_path_pk" PRIMARY KEY("run_id","path"),
	CONSTRAINT "run_files_blob_sha_check" CHECK (length("run_files"."blob_sha") in (40, 64))
);
--> statement-breakpoint
CREATE TABLE "run_person_narratives" (
	"run_id" uuid NOT NULL,
	"person_id" bigint NOT NULL,
	"llm_cache_key" text NOT NULL,
	"prompt_version" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"narrative" jsonb NOT NULL,
	"claims_total" integer NOT NULL,
	"claims_dropped" integer NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_person_narratives_run_id_person_id_pk" PRIMARY KEY("run_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "run_person_stats" (
	"run_id" uuid NOT NULL,
	"person_id" bigint NOT NULL,
	"is_bot" boolean NOT NULL,
	"commits" integer NOT NULL,
	"lines_added_effective" double precision NOT NULL,
	"lines_deleted_effective" double precision NOT NULL,
	"lines_added_raw" double precision NOT NULL,
	"lines_deleted_raw" double precision NOT NULL,
	"lines_excluded" jsonb NOT NULL,
	"lines_by_class" jsonb NOT NULL,
	"lines_added_ownership" double precision NOT NULL,
	"surviving_lines" double precision NOT NULL,
	"survival_rate" real,
	"surviving_share" real NOT NULL,
	"churn_lines_self" double precision NOT NULL,
	"churn_lines_others" double precision NOT NULL,
	"churn_rate" real,
	"commits_reverted" integer NOT NULL,
	"files_touched" integer NOT NULL,
	"modules_touched" integer NOT NULL,
	"modules_top_owner" integer NOT NULL,
	"modules_sole_knowledge" integer NOT NULL,
	"prs_opened" integer NOT NULL,
	"prs_merged" integer NOT NULL,
	"prs_by_kind" jsonb NOT NULL,
	"pr_median_hours_to_merge" real,
	"issues_closed" integer NOT NULL,
	"issues_closed_weighted" real NOT NULL,
	"reviews_substantive" integer NOT NULL,
	"reviews_approval_only" integer NOT NULL,
	"reviews_total" integer NOT NULL,
	"prs_reviewed" integer NOT NULL,
	"authors_reviewed" integer NOT NULL,
	"first_responses" integer NOT NULL,
	"median_first_response_hours" real,
	"first_contribution_at" timestamp with time zone NOT NULL,
	"last_contribution_at" timestamp with time zone NOT NULL,
	"tenure_days" integer NOT NULL,
	"active_weeks" integer NOT NULL,
	"active_week_ratio" real NOT NULL,
	CONSTRAINT "run_person_stats_run_id_person_id_pk" PRIMARY KEY("run_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "run_person_weekly" (
	"run_id" uuid NOT NULL,
	"person_id" bigint NOT NULL,
	"week" date NOT NULL,
	"commits" integer DEFAULT 0 NOT NULL,
	"lines_added_effective" double precision DEFAULT 0 NOT NULL,
	"lines_deleted_effective" double precision DEFAULT 0 NOT NULL,
	"surviving_lines" double precision DEFAULT 0 NOT NULL,
	"lines_added_ownership" double precision DEFAULT 0 NOT NULL,
	"churn_lines" double precision DEFAULT 0 NOT NULL,
	"prs_opened" integer DEFAULT 0 NOT NULL,
	"prs_merged" integer DEFAULT 0 NOT NULL,
	"prs_merged_feat" integer DEFAULT 0 NOT NULL,
	"prs_merged_fix" integer DEFAULT 0 NOT NULL,
	"prs_merged_refactor" integer DEFAULT 0 NOT NULL,
	"prs_merged_perf" integer DEFAULT 0 NOT NULL,
	"prs_merged_test" integer DEFAULT 0 NOT NULL,
	"prs_merged_docs" integer DEFAULT 0 NOT NULL,
	"prs_merged_chore" integer DEFAULT 0 NOT NULL,
	"prs_merged_other" integer DEFAULT 0 NOT NULL,
	"reviews_substantive" integer DEFAULT 0 NOT NULL,
	"reviews_approval_only" integer DEFAULT 0 NOT NULL,
	"first_responses" integer DEFAULT 0 NOT NULL,
	"issues_closed" integer DEFAULT 0 NOT NULL,
	"issues_closed_weighted" real DEFAULT 0 NOT NULL,
	CONSTRAINT "run_person_weekly_run_id_person_id_week_pk" PRIMARY KEY("run_id","person_id","week")
);
--> statement-breakpoint
CREATE TABLE "run_pr_credits" (
	"run_id" uuid NOT NULL,
	"pr_number" integer NOT NULL,
	"person_id" bigint NOT NULL,
	"role" "credit_role" NOT NULL,
	CONSTRAINT "run_pr_credits_run_id_pr_number_person_id_pk" PRIMARY KEY("run_id","pr_number","person_id")
);
--> statement-breakpoint
CREATE TABLE "run_prs" (
	"run_id" uuid NOT NULL,
	"pr_number" integer NOT NULL,
	"kind" "pr_kind" NOT NULL,
	"kind_source" "kind_source" NOT NULL,
	"primary_area_id" integer,
	"module_area_ids" integer[] DEFAULT '{}' NOT NULL,
	"lines_effective" double precision NOT NULL,
	"is_reverted" boolean NOT NULL,
	CONSTRAINT "run_prs_run_id_pr_number_pk" PRIMARY KEY("run_id","pr_number")
);
--> statement-breakpoint
CREATE TABLE "run_repo_stats" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"contributors" integer NOT NULL,
	"bots_excluded" integer NOT NULL,
	"unlinked_people" integer NOT NULL,
	"commits" integer NOT NULL,
	"lines_added_effective" double precision NOT NULL,
	"lines_deleted_effective" double precision NOT NULL,
	"lines_excluded" jsonb NOT NULL,
	"lines_by_class" jsonb NOT NULL,
	"ownership_lines_total" integer NOT NULL,
	"surviving_lines_attributed" double precision NOT NULL,
	"prs_merged" integer NOT NULL,
	"prs_by_kind" jsonb NOT NULL,
	"reviews_substantive" integer NOT NULL,
	"issues_closed" integer NOT NULL,
	"first_commit_at" timestamp with time zone,
	"last_commit_at" timestamp with time zone,
	"modules_count" integer NOT NULL,
	"modules_at_risk" integer NOT NULL,
	"head_files_by_class" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"repo_id" bigint,
	"requested_owner" text NOT NULL,
	"requested_name" text NOT NULL,
	"requested_key" text NOT NULL,
	"kind" "run_kind" NOT NULL,
	"status" "run_status" DEFAULT 'queued' NOT NULL,
	"stage" "run_stage",
	"stages" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"progress" jsonb,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"error_message" text,
	"base_run_id" uuid,
	"duplicate_of_run_id" uuid,
	"head_sha" text,
	"from_sha" text,
	"github_synced_at" timestamp with time zone,
	"ownership_method" text,
	"ownership_coverage" real,
	"llm_provider" text,
	"llm_fast_model" text,
	"llm_smart_model" text,
	"waiting_until" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "runs_head_sha_check" CHECK (length("runs"."head_sha") in (40, 64)),
	CONSTRAINT "runs_from_sha_check" CHECK (length("runs"."from_sha") in (40, 64))
);
--> statement-breakpoint
ALTER TABLE "blame_files" ADD CONSTRAINT "blame_files_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blame_segments" ADD CONSTRAINT "blame_segments_blame_file_fk" FOREIGN KEY ("repo_id","path","blob_sha","blame_version") REFERENCES "public"."blame_files"("repo_id","path","blob_sha","blame_version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blob_stats" ADD CONSTRAINT "blob_stats_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commit_authors" ADD CONSTRAINT "commit_authors_commit_fk" FOREIGN KEY ("repo_id","sha") REFERENCES "public"."commits"("repo_id","sha") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commits" ADD CONSTRAINT "commits_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_changes" ADD CONSTRAINT "file_changes_commit_fk" FOREIGN KEY ("repo_id","sha") REFERENCES "public"."commits"("repo_id","sha") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_cache" ADD CONSTRAINT "llm_cache_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_aliases" ADD CONSTRAINT "person_aliases_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_aliases" ADD CONSTRAINT "person_aliases_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_commits" ADD CONSTRAINT "pr_commits_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_files" ADD CONSTRAINT "pr_files_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_issue_links" ADD CONSTRAINT "pr_issue_links_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_reviews" ADD CONSTRAINT "pr_reviews_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pr_summaries" ADD CONSTRAINT "pr_summaries_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_author_person_id_people_id_fk" FOREIGN KEY ("author_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_names" ADD CONSTRAINT "repo_names_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_current_run_id_runs_id_fk" FOREIGN KEY ("current_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_area_person_stats" ADD CONSTRAINT "run_area_person_stats_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_area_person_weekly" ADD CONSTRAINT "run_area_person_weekly_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_areas" ADD CONSTRAINT "run_areas_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_feature_clusters" ADD CONSTRAINT "run_feature_clusters_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_files" ADD CONSTRAINT "run_files_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_person_narratives" ADD CONSTRAINT "run_person_narratives_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_person_stats" ADD CONSTRAINT "run_person_stats_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_person_weekly" ADD CONSTRAINT "run_person_weekly_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_pr_credits" ADD CONSTRAINT "run_pr_credits_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_prs" ADD CONSTRAINT "run_prs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_repo_stats" ADD CONSTRAINT "run_repo_stats_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blame_segments_repo_id_commit_sha_idx" ON "blame_segments" USING btree ("repo_id","commit_sha");--> statement-breakpoint
CREATE INDEX "commit_authors_repo_id_email_hmac_idx" ON "commit_authors" USING btree ("repo_id","email_hmac");--> statement-breakpoint
CREATE INDEX "commits_repo_id_authored_at_idx" ON "commits" USING btree ("repo_id","authored_at");--> statement-breakpoint
CREATE INDEX "commits_repo_id_pr_number_idx" ON "commits" USING btree ("repo_id","pr_number");--> statement-breakpoint
CREATE INDEX "commits_repo_id_reverts_sha_idx" ON "commits" USING btree ("repo_id","reverts_sha") WHERE "commits"."reverts_sha" is not null;--> statement-breakpoint
CREATE INDEX "people_login_trgm_idx" ON "people" USING gin ("login" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "people_display_name_trgm_idx" ON "people" USING gin ("display_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "person_aliases_repo_id_person_id_idx" ON "person_aliases" USING btree ("repo_id","person_id");--> statement-breakpoint
CREATE INDEX "pr_commits_repo_id_sha_idx" ON "pr_commits" USING btree ("repo_id","sha");--> statement-breakpoint
CREATE INDEX "pr_files_repo_id_path_idx" ON "pr_files" USING btree ("repo_id","path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "pr_issue_links_repo_id_issue_number_idx" ON "pr_issue_links" USING btree ("repo_id","issue_number");--> statement-breakpoint
CREATE INDEX "pr_reviews_repo_id_reviewer_submitted_at_idx" ON "pr_reviews" USING btree ("repo_id","reviewer_person_id","submitted_at");--> statement-breakpoint
CREATE INDEX "pr_reviews_repo_id_pr_number_idx" ON "pr_reviews" USING btree ("repo_id","pr_number");--> statement-breakpoint
CREATE UNIQUE INDEX "pr_summaries_repo_pr_prompt_model_uq" ON "pr_summaries" USING btree ("repo_id","pr_number","prompt_version","model");--> statement-breakpoint
CREATE INDEX "pull_requests_repo_id_merged_at_idx" ON "pull_requests" USING btree ("repo_id","merged_at");--> statement-breakpoint
CREATE INDEX "pull_requests_repo_id_author_person_id_idx" ON "pull_requests" USING btree ("repo_id","author_person_id");--> statement-breakpoint
CREATE INDEX "pull_requests_repo_id_updated_at_gh_idx" ON "pull_requests" USING btree ("repo_id","updated_at_gh");--> statement-breakpoint
CREATE INDEX "pull_requests_title_trgm_idx" ON "pull_requests" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "repos_owner_lower_name_lower_uq" ON "repos" USING btree ("owner_lower","name_lower");--> statement-breakpoint
CREATE INDEX "run_area_person_stats_run_id_person_id_idx" ON "run_area_person_stats" USING btree ("run_id","person_id");--> statement-breakpoint
CREATE INDEX "run_area_person_weekly_run_id_area_id_week_idx" ON "run_area_person_weekly" USING btree ("run_id","area_id","week");--> statement-breakpoint
CREATE UNIQUE INDEX "run_areas_run_id_path_uq" ON "run_areas" USING btree ("run_id","path");--> statement-breakpoint
CREATE INDEX "run_areas_run_id_parent_id_idx" ON "run_areas" USING btree ("run_id","parent_id");--> statement-breakpoint
CREATE INDEX "run_areas_path_trgm_idx" ON "run_areas" USING gin ("path" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "run_events_run_id_at_idx" ON "run_events" USING btree ("run_id","at");--> statement-breakpoint
CREATE INDEX "run_feature_clusters_run_id_person_id_idx" ON "run_feature_clusters" USING btree ("run_id","person_id");--> statement-breakpoint
CREATE INDEX "run_files_run_id_area_id_idx" ON "run_files" USING btree ("run_id","area_id");--> statement-breakpoint
CREATE INDEX "run_person_weekly_run_id_week_idx" ON "run_person_weekly" USING btree ("run_id","week");--> statement-breakpoint
CREATE INDEX "run_pr_credits_run_id_person_id_idx" ON "run_pr_credits" USING btree ("run_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_active_requested_key_uq" ON "runs" USING btree ("requested_key") WHERE "runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "runs_active_repo_id_uq" ON "runs" USING btree ("repo_id") WHERE "runs"."status" in ('queued', 'running') and "runs"."repo_id" is not null;--> statement-breakpoint
CREATE INDEX "runs_status_created_at_idx" ON "runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "runs_repo_id_created_at_idx" ON "runs" USING btree ("repo_id","created_at" DESC NULLS FIRST);