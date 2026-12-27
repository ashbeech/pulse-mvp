CREATE TYPE "public"."agent_token_kind" AS ENUM('fleet', 'machine', 'enrolment');--> statement-breakpoint
CREATE TABLE "memberships" (
	"user_id" uuid NOT NULL,
	"organisation_id" uuid NOT NULL,
	"role" "user_role" NOT NULL,
	CONSTRAINT "memberships_pkey" PRIMARY KEY("user_id","organisation_id")
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups" (
	"machine_id" uuid NOT NULL,
	"organisation_id" uuid NOT NULL,
	"bucket_at" timestamp with time zone NOT NULL,
	"samples" integer NOT NULL,
	"cpu_min" real NOT NULL,
	"cpu_avg" real NOT NULL,
	"cpu_max" real NOT NULL,
	"memory_min" real NOT NULL,
	"memory_avg" real NOT NULL,
	"memory_max" real NOT NULL,
	"latency_avg" real NOT NULL,
	"latency_max" real NOT NULL,
	CONSTRAINT "telemetry_rollups_pkey" PRIMARY KEY("machine_id","bucket_at")
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_organisation_id_organisations_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "kind" "agent_token_kind" DEFAULT 'fleet' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD CONSTRAINT "telemetry_rollups_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "public"."machines"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telemetry_rollups_organisation_idx" ON "telemetry_rollups" USING btree ("organisation_id","bucket_at");--> statement-breakpoint
CREATE INDEX "telemetry_rollups_bucket_idx" ON "telemetry_rollups" USING btree ("bucket_at");--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "public"."machines"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Edited by hand: copy each user's organisation and role before the columns go.
INSERT INTO "memberships" ("user_id", "organisation_id", "role") SELECT "id", "organisation_id", "role" FROM "users";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "organisation_id";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "role";--> statement-breakpoint
-- Edited by hand: Postgres cannot turn a table into a partitioned one, so build a new table and copy the recent rows.
ALTER TABLE "telemetry_samples" RENAME TO "telemetry_samples_old";--> statement-breakpoint
ALTER TABLE "telemetry_samples_old" DROP CONSTRAINT "telemetry_samples_pkey", DROP CONSTRAINT "telemetry_samples_machine_fk";--> statement-breakpoint
DROP INDEX "telemetry_samples_history_idx", "telemetry_samples_received_idx";--> statement-breakpoint
CREATE TABLE "telemetry_samples" (LIKE "telemetry_samples_old" INCLUDING DEFAULTS) PARTITION BY RANGE ("measured_at");--> statement-breakpoint
-- Catches samples outside every other partition, such as those from an agent with a wrong clock.
CREATE TABLE "telemetry_samples_default" PARTITION OF "telemetry_samples" DEFAULT;--> statement-breakpoint
-- The names and the 15-minute step match partitions.ts, which takes over from here.
DO $$
DECLARE lower_bound timestamptz;
BEGIN
  FOR lower_bound IN
    SELECT generate_series(
      date_bin('15 minutes', now() - interval '2 hours', 'epoch'::timestamptz), now() + interval '2 hours', interval '15 minutes')
  LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF telemetry_samples FOR VALUES FROM (%L) TO (%L)',
      'telemetry_samples_p' || to_char(lower_bound AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MI'), lower_bound, lower_bound + interval '15 minutes');
  END LOOP;
END $$;--> statement-breakpoint
INSERT INTO "telemetry_samples" SELECT * FROM "telemetry_samples_old" WHERE "measured_at" > now() - interval '2 hours';--> statement-breakpoint
DROP TABLE "telemetry_samples_old";--> statement-breakpoint
-- Added after the copy, because checking a million rows together is far quicker than one at a time.
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_pkey" PRIMARY KEY ("machine_id","sequence","measured_at");--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "machines"("organisation_id","id");--> statement-breakpoint
CREATE INDEX "telemetry_samples_history_idx" ON "telemetry_samples" ("organisation_id","machine_id","measured_at" DESC);--> statement-breakpoint
CREATE INDEX "telemetry_samples_received_idx" ON "telemetry_samples" ("received_at");--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_machine_matches_kind" CHECK (("agent_tokens"."kind" = 'machine') = ("agent_tokens"."machine_id" is not null));