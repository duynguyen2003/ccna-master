-- BE-08: deletion ledger. One row per deleted conversation epoch or deleted account,
-- with ids and times only (no chat text, email or name). It is exported before a
-- restore from an older backup and applied afterwards. No foreign keys: a row must
-- outlive the conversation and account it describes. Additive; no existing table changes.
CREATE TABLE "ai_deletion_ledger" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "conversation_id" UUID,
    "conversation_epoch" INTEGER,
    "user_id" INTEGER,
    "requested_at" TIMESTAMPTZ(3) NOT NULL,
    "purged_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_deletion_ledger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_deletion_ledger_conversation_id_conversation_epoch_key" ON "ai_deletion_ledger"("conversation_id", "conversation_epoch");
CREATE UNIQUE INDEX "ai_deletion_ledger_user_id_key" ON "ai_deletion_ledger"("user_id");
CREATE INDEX "ai_deletion_ledger_purged_at_idx" ON "ai_deletion_ledger"("purged_at");

ALTER TABLE "ai_deletion_ledger"
  ADD CONSTRAINT "ai_deletion_ledger_shape_check" CHECK (
    (kind = 'CONVERSATION' AND conversation_id IS NOT NULL AND conversation_epoch >= 1 AND user_id IS NULL) OR
    (kind = 'ACCOUNT' AND user_id IS NOT NULL AND conversation_id IS NULL AND conversation_epoch IS NULL)
  );
