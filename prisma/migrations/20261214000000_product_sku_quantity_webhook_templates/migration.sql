-- AlterTable
ALTER TABLE "IntegrationProfile"
    ADD COLUMN "webhookMethod" TEXT NOT NULL DEFAULT 'POST',
    ADD COLUMN "webhookHeaders" JSONB,
    ADD COLUMN "webhookBodyTemplate" TEXT;

-- AlterTable
ALTER TABLE "Form"
    ADD COLUMN "webhookBodyTemplate" TEXT;

-- AlterTable
ALTER TABLE "Product"
    ADD COLUMN "sku" TEXT;

-- AlterTable
ALTER TABLE "Payment"
    ADD COLUMN "invoiceNumber" SERIAL NOT NULL,
    ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "unitPrice" INTEGER,
    ADD COLUMN "unitSpecialPrice" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Payment_invoiceNumber_key" ON "Payment"("invoiceNumber");
