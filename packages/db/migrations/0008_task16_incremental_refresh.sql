ALTER TABLE "people" ADD COLUMN "merged_into_person_id" bigint;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "classify_paths_hash" text;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_merged_into_person_id_people_id_fk" FOREIGN KEY ("merged_into_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "people_merged_into_idx" ON "people" USING btree ("merged_into_person_id") WHERE "people"."merged_into_person_id" is not null;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_not_merged_into_self_check" CHECK ("people"."merged_into_person_id" <> "people"."id");