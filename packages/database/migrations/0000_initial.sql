CREATE TYPE "public"."alert_rule" AS ENUM('cpu_high', 'memory_high');--> statement-breakpoint
CREATE TYPE "public"."alert_severity" AS ENUM('warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."connection_status" AS ENUM('online', 'offline');--> statement-breakpoint
CREATE TYPE "public"."machine_kind" AS ENUM('workstation', 'vdi');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'viewer');--> statement-breakpoint
CREATE TABLE "agent_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agent_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"rule" "alert_rule" NOT NULL,
	"severity" "alert_severity" NOT NULL,
	"value" real NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "machine_latest" (
	"machine_id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"status" "connection_status" DEFAULT 'online' NOT NULL,
	"sequence" bigint NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cpu_percent" real NOT NULL,
	"memory_percent" real NOT NULL,
	"disk_percent" real NOT NULL,
	"network_latency_ms" real NOT NULL,
	"packet_loss_percent" real NOT NULL,
	"uptime_seconds" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "machines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"hostname" text NOT NULL,
	"kind" "machine_kind" NOT NULL,
	"os" text NOT NULL,
	"location" text NOT NULL,
	"cpu_cores" integer NOT NULL,
	"memory_gb" integer NOT NULL,
	CONSTRAINT "machines_organisation_id_id_key" UNIQUE("organisation_id","id"),
	CONSTRAINT "machines_organisation_id_hostname_key" UNIQUE("organisation_id","hostname")
);
--> statement-breakpoint
CREATE TABLE "organisations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "organisations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"event" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telemetry_samples" (
	"machine_id" uuid NOT NULL,
	"organisation_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cpu_percent" real NOT NULL,
	"memory_percent" real NOT NULL,
	"disk_percent" real NOT NULL,
	"network_latency_ms" real NOT NULL,
	"packet_loss_percent" real NOT NULL,
	"uptime_seconds" integer NOT NULL,
	CONSTRAINT "telemetry_samples_pkey" PRIMARY KEY("machine_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "user_role" NOT NULL,
	"is_operator" boolean DEFAULT false NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "public"."machines"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_latest" ADD CONSTRAINT "machine_latest_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "public"."machines"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_machine_fk" FOREIGN KEY ("organisation_id","machine_id") REFERENCES "public"."machines"("organisation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_one_open_per_rule" ON "alerts" USING btree ("machine_id","rule") WHERE "alerts"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "alerts_organisation_opened_idx" ON "alerts" USING btree ("organisation_id","opened_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "machine_latest_organisation_idx" ON "machine_latest" USING btree ("organisation_id");--> statement-breakpoint
CREATE INDEX "telemetry_samples_history_idx" ON "telemetry_samples" USING btree ("organisation_id","machine_id","measured_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "telemetry_samples_received_idx" ON "telemetry_samples" USING btree ("received_at");