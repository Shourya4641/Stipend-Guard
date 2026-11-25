CREATE TABLE "payments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"network" text NOT NULL,
	"sender" text NOT NULL,
	"sponsor" text NOT NULL,
	"recipient" text NOT NULL,
	"nonce" bigint NOT NULL,
	"expiry" bigint NOT NULL,
	"amount" numeric(39, 0) NOT NULL,
	"asset" text NOT NULL,
	"resource_url" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"tx_hash" text,
	"reject_tag" text,
	"invalid_receipt" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "payments_state_check" CHECK ("payments"."state" in ('pending', 'expired', 'confirmed', 'failed', 'landed_unverified', 'foreign')),
	CONSTRAINT "payments_amount_unsigned" CHECK ("payments"."amount" >= 0),
	CONSTRAINT "payments_nonce_positive" CHECK ("payments"."nonce" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payments_tx_hash_uq" ON "payments" USING btree ("network","tx_hash") WHERE "payments"."tx_hash" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_sender_nonce_uq" ON "payments" USING btree ("network","sender","nonce") WHERE "payments"."state" <> 'expired';--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_pending_uq" ON "payments" USING btree ("network","sender") WHERE "payments"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "payments_sender_time_idx" ON "payments" USING btree ("sender","created_at");