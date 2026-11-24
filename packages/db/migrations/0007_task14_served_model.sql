ALTER TABLE "llm_cache" ADD COLUMN "served_model" text;--> statement-breakpoint
ALTER TABLE "pr_summaries" ADD COLUMN "served_model" text;--> statement-breakpoint
ALTER TABLE "run_person_narratives" ADD COLUMN "served_model" text;