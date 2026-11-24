ALTER TABLE "run_area_person_stats" ALTER COLUMN "surviving_share" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "run_areas" ALTER COLUMN "top_owner_share" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "run_areas" ALTER COLUMN "ownership_coverage" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "run_person_stats" ALTER COLUMN "survival_rate" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "run_person_stats" ALTER COLUMN "surviving_share" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "ownership_coverage" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "run_areas" ADD COLUMN "module_ownership_lines" integer;