-- CreateEnum
CREATE TYPE "PayinStatus" AS ENUM ('SUBMITTING', 'SUBMITTED', 'CONFIRMED', 'FAILED');

-- AlterTable
ALTER TABLE "SalaryPayment" ADD COLUMN     "splitSkipReason" TEXT;

-- CreateTable
CREATE TABLE "AdminPayinRun" (
    "id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "adminId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "providerReference" TEXT NOT NULL,
    "providerStatus" TEXT,
    "status" "PayinStatus" NOT NULL DEFAULT 'SUBMITTING',
    "failureReason" TEXT,
    "salaryPaymentId" UUID,
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminPayinRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminPayinRun_reference_key" ON "AdminPayinRun"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "AdminPayinRun_providerReference_key" ON "AdminPayinRun"("providerReference");

-- CreateIndex
CREATE UNIQUE INDEX "AdminPayinRun_salaryPaymentId_key" ON "AdminPayinRun"("salaryPaymentId");

-- CreateIndex
CREATE INDEX "AdminPayinRun_userId_createdAt_idx" ON "AdminPayinRun"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AdminPayinRun_createdAt_idx" ON "AdminPayinRun"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AdminPayinRun_adminId_idempotencyKey_key" ON "AdminPayinRun"("adminId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "AdminPayinRun" ADD CONSTRAINT "AdminPayinRun_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminPayinRun" ADD CONSTRAINT "AdminPayinRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminPayinRun" ADD CONSTRAINT "AdminPayinRun_salaryPaymentId_fkey" FOREIGN KEY ("salaryPaymentId") REFERENCES "SalaryPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A confirmed run always points at its salary payment.
ALTER TABLE "AdminPayinRun" ADD CONSTRAINT "AdminPayinRun_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "AdminPayinRun" ADD CONSTRAINT "AdminPayinRun_confirmed_has_payment" CHECK ("status" <> 'CONFIRMED' OR "salaryPaymentId" IS NOT NULL);
