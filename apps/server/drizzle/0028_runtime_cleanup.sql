-- claude-runtime-r1 T13b (AC-CR1-13b): removes what the LangGraph runtime left in the database. drizzle-kit cannot
-- express data steps, so they are hand-written here, ahead of the generated statements:
-- - LangGraph's checkpointer created its four tables at runtime (no migration ever did), so they are dropped only if
--   they exist;
-- - episode summary turns go with the `summary` kind / role the generated part removes from the enums; old compaction
--   stored a summary turn's id as the source of the facts it extracted (`user_facts.source_turn_id`, FK ON DELETE NO
--   ACTION), so those facts are kept with the link set to NULL first, or the DELETE would abort;
-- - `mode` is backfilled from the graph's phase where it is null (registration -> onboarding; chat, plan_creation,
--   session_planning -> coach; training -> workout) before the generated part makes it NOT NULL; a row with neither
--   a mode nor a phase has no CASE branch, stays null and makes SET NOT NULL abort the migration;
-- - a `budget_exhausted` run becomes `core_error` (its error_class is kept) before the outcome enum loses the value.
DROP TABLE IF EXISTS "checkpoint_writes";--> statement-breakpoint
DROP TABLE IF EXISTS "checkpoint_blobs";--> statement-breakpoint
DROP TABLE IF EXISTS "checkpoints";--> statement-breakpoint
DROP TABLE IF EXISTS "checkpoint_migrations";--> statement-breakpoint
UPDATE "user_facts" SET "source_turn_id" = NULL WHERE "source_turn_id" IN (SELECT "id" FROM "conversation_turns" WHERE "kind" = 'summary' OR "role" = 'summary');--> statement-breakpoint
DELETE FROM "conversation_turns" WHERE "kind" = 'summary' OR "role" = 'summary';--> statement-breakpoint
UPDATE "conversation_turns" SET "mode" = (CASE "phase" WHEN 'registration' THEN 'onboarding' WHEN 'chat' THEN 'coach' WHEN 'plan_creation' THEN 'coach' WHEN 'session_planning' THEN 'coach' WHEN 'training' THEN 'workout' END)::"coach_mode" WHERE "mode" IS NULL;--> statement-breakpoint
UPDATE "conversation_runs" SET "mode" = (CASE "phase_in" WHEN 'registration' THEN 'onboarding' WHEN 'chat' THEN 'coach' WHEN 'plan_creation' THEN 'coach' WHEN 'session_planning' THEN 'coach' WHEN 'training' THEN 'workout' END)::"coach_mode" WHERE "mode" IS NULL;--> statement-breakpoint
UPDATE "conversation_runs" SET "outcome" = 'core_error' WHERE "outcome" = 'budget_exhausted';--> statement-breakpoint
ALTER TABLE "conversation_summaries" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "load_recommendations" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "conversation_summaries" CASCADE;--> statement-breakpoint
DROP TABLE "load_recommendations" CASCADE;--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."conversation_role";--> statement-breakpoint
CREATE TYPE "public"."conversation_role" AS ENUM('user', 'assistant', 'system');--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "role" SET DATA TYPE "public"."conversation_role" USING "role"::"public"."conversation_role";--> statement-breakpoint
ALTER TABLE "conversation_runs" ALTER COLUMN "outcome" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."conversation_run_outcome";--> statement-breakpoint
CREATE TYPE "public"."conversation_run_outcome" AS ENUM('ok', 'llm_unavailable', 'core_error', 'limit_reached');--> statement-breakpoint
ALTER TABLE "conversation_runs" ALTER COLUMN "outcome" SET DATA TYPE "public"."conversation_run_outcome" USING "outcome"::"public"."conversation_run_outcome";--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "kind" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "kind" SET DEFAULT 'human'::text;--> statement-breakpoint
DROP TYPE "public"."conversation_turn_kind";--> statement-breakpoint
CREATE TYPE "public"."conversation_turn_kind" AS ENUM('human', 'ai', 'tool_call', 'tool_result', 'system_note');--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "kind" SET DEFAULT 'human'::"public"."conversation_turn_kind";--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "kind" SET DATA TYPE "public"."conversation_turn_kind" USING "kind"::"public"."conversation_turn_kind";--> statement-breakpoint
DROP INDEX "idx_conversation_turns_user_phase_created";--> statement-breakpoint
ALTER TABLE "conversation_runs" ALTER COLUMN "mode" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "mode" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_conversation_turns_user_mode_created" ON "conversation_turns" USING btree ("user_id","mode","created_at");--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "phase_in";--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "phase_out";--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "prompt_versions";--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "tokens_reasoning";--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "transition";--> statement-breakpoint
ALTER TABLE "conversation_runs" DROP COLUMN "budget_report";--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP COLUMN "phase";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "reasoning_tokens";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_expected";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_diverged_at";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_shared_prefix_tokens";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_gap_ms";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_break";--> statement-breakpoint
ALTER TABLE "llm_calls" DROP COLUMN "cache_break_lost_tokens";--> statement-breakpoint
DROP TYPE "public"."conversation_phase";