ALTER TABLE "Payment"
    ADD COLUMN "settledAt" TIMESTAMP(3),
    ADD COLUMN "verificationAttempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "nextVerificationAt" TIMESTAMP(3);

CREATE INDEX "Payment_nextVerificationAt_idx" ON "Payment"("nextVerificationAt");
