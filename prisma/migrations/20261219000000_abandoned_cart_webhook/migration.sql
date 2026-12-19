-- CreateEnum
CREATE TYPE "WebhookKind" AS ENUM ('STANDARD', 'ABANDONED_CART');

-- AlterTable
ALTER TABLE "Form"
    ADD COLUMN "abandonedCartEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "abandonedProfileId" TEXT,
    ADD COLUMN "abandonedWebhookUrl" TEXT,
    ADD COLUMN "abandonedWebhookMethod" TEXT NOT NULL DEFAULT 'POST',
    ADD COLUMN "abandonedWebhookHeaders" JSONB,
    ADD COLUMN "abandonedWebhookBodyTemplate" TEXT;

-- AlterTable
ALTER TABLE "FormSubmission"
    ADD COLUMN "abandonedWebhookStatus" "OutboxStatus",
    ADD COLUMN "abandonedWebhookAttempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "abandonedWebhookLastError" TEXT,
    ADD COLUMN "abandonedWebhookWindow" TEXT;

-- AlterTable
ALTER TABLE "WebhookInvocation"
    ADD COLUMN "kind" "WebhookKind" NOT NULL DEFAULT 'STANDARD';

-- CreateIndex
CREATE INDEX "Form_abandonedProfileId_idx" ON "Form"("abandonedProfileId");
CREATE INDEX "FormSubmission_abandonedWebhookStatus_idx" ON "FormSubmission"("abandonedWebhookStatus");
CREATE INDEX "FormSubmission_formId_createdAt_idx" ON "FormSubmission"("formId", "createdAt");
CREATE INDEX "WebhookInvocation_kind_createdAt_idx" ON "WebhookInvocation"("kind", "createdAt");

-- AddForeignKey
ALTER TABLE "Form" ADD CONSTRAINT "Form_abandonedProfileId_fkey" FOREIGN KEY ("abandonedProfileId") REFERENCES "IntegrationProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
