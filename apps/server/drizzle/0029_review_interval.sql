-- claude-runtime-r1 D40 (2026-12-09): a long-term fact stores the review interval (days) its review date is set from.
-- The generated statement adds the column; the hand-written backfill below gives every existing long-term row (any
-- status) with a review date the interval that date implies, clamp(round(days(review_after - created_at)), 14, 182) —
-- the long-term class bounds (FACT_LIFECYCLE_BOUNDS.longTerm). A long-term row without a review date, short and
-- permanent rows stay null (LEAST / GREATEST ignore NULL, so the review_after filter is what keeps those null).
ALTER TABLE "user_facts" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
UPDATE "user_facts" SET "review_interval_days" = LEAST(182, GREATEST(14, round(EXTRACT(EPOCH FROM ("review_after" - "created_at")) / 86400)))::integer WHERE "durability" = 'long_term' AND "review_after" IS NOT NULL;
