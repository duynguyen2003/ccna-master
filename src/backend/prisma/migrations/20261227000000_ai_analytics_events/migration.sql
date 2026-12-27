-- BE-07: pseudonymous analytics copy of outbox events. The exporter inserts with
-- ON CONFLICT (event_id) DO NOTHING, so a retried export never counts twice.
-- Rows hold ids, codes and an HMAC actor key only: no prompt, CLI output or answer.
CREATE TABLE "ai_analytics_events" (
    "event_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "exported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_key" CHAR(32),
    "lab_id" INTEGER,
    "attempt_id" UUID,
    "properties" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "ai_analytics_events_pkey" PRIMARY KEY ("event_id")
);

CREATE INDEX "ai_analytics_events_name_occurred_idx" ON "ai_analytics_events"("name", "occurred_at");
CREATE INDEX "ai_analytics_events_lab_occurred_idx" ON "ai_analytics_events"("lab_id", "occurred_at");
CREATE INDEX "ai_analytics_events_attempt_idx" ON "ai_analytics_events"("attempt_id");
