CREATE TYPE "public"."agent_session_close_reason" AS ENUM('gap', 'mode_change', 'workout_changed', 'compact', 'cleared', 'missing');--> statement-breakpoint
CREATE TYPE "public"."coach_mode" AS ENUM('onboarding', 'coach', 'workout');--> statement-breakpoint
ALTER TYPE "public"."conversation_run_outcome" ADD VALUE 'limit_reached';--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"mode" "coach_mode" NOT NULL,
	"workout_session_id" uuid,
	"started_at" timestamp NOT NULL,
	"last_turn_at" timestamp NOT NULL,
	"closed_at" timestamp,
	"close_reason" "agent_session_close_reason",
	"note" jsonb,
	"jobs_finished_at" timestamp,
	"jobs_error" text
);
--> statement-breakpoint
ALTER TABLE "conversation_runs" ALTER COLUMN "phase_in" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ALTER COLUMN "phase" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD COLUMN "mode" "coach_mode";--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD COLUMN "agent_session_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD COLUMN "cost_usd" numeric(12, 6);--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD COLUMN "num_turns" integer;--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD COLUMN "rate_limit" jsonb;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "mode" "coach_mode";--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_workout_session_id_workout_sessions_id_fk" FOREIGN KEY ("workout_session_id") REFERENCES "public"."workout_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_agent_sessions_open_user" ON "agent_sessions" USING btree ("user_id") WHERE closed_at IS NULL;--> statement-breakpoint
CREATE INDEX "idx_agent_sessions_user_closed" ON "agent_sessions" USING btree ("user_id","closed_at");--> statement-breakpoint
ALTER TABLE "conversation_runs" ADD CONSTRAINT "conversation_runs_agent_session_id_agent_sessions_id_fk" FOREIGN KEY ("agent_session_id") REFERENCES "public"."agent_sessions"("id") ON DELETE no action ON UPDATE no action;