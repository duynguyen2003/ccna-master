-- OPS-04: request limits shared by every backend replica. Each row is one fixed window
-- for one key (a user id, or an address plus account), so two replicas count the same
-- learner once instead of each keeping its own counter in memory. Keys hold no email or
-- password: account keys are hashed before they are stored. Additive; no existing table changes.
CREATE TABLE "rate_limit_counters" (
    "key" VARCHAR(160) NOT NULL,
    "hits" INTEGER NOT NULL,
    "reset_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limit_counters_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "rate_limit_counters_reset_at_idx" ON "rate_limit_counters"("reset_at");
