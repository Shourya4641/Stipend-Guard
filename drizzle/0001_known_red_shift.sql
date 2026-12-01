CREATE TABLE "mandates" (
	"owner" text NOT NULL,
	"agent" text NOT NULL,
	"network" text NOT NULL,
	"version" bigint NOT NULL,
	"mandate_sha256" text NOT NULL,
	"envelope" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mandates_owner_agent_network_pk" PRIMARY KEY("owner","agent","network")
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "mandate_sha256" text;