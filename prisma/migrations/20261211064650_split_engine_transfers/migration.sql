-- CreateEnum
CREATE TYPE "SplitTrigger" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "SplitExecutionStatus" AS ENUM ('PENDING', 'SUCCESSFUL', 'PARTIALLY_COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "AllocationStatus" AS ENUM ('PENDING', 'SUCCESSFUL', 'FAILED', 'SKIPPED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SkipReason" AS ENUM ('INSUFFICIENT_FUNDS', 'INELIGIBLE', 'LIMIT_EXCEEDED', 'DESTINATION_REMOVED', 'ZERO_AMOUNT');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('QUEUED', 'SUBMITTED', 'SUCCEEDED', 'FAILED', 'REVERSED');

-- CreateTable
CREATE TABLE "SplitExecution" (
    "id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "trigger" "SplitTrigger" NOT NULL,
    "salaryPaymentId" UUID,
    "payCycle" TEXT,
    "baseAmount" BIGINT NOT NULL,
    "availableAmount" BIGINT NOT NULL,
    "totalToWallets" BIGINT NOT NULL DEFAULT 0,
    "totalToBeneficiaries" BIGINT NOT NULL DEFAULT 0,
    "totalFees" BIGINT NOT NULL DEFAULT 0,
    "remainingAmount" BIGINT NOT NULL,
    "status" "SplitExecutionStatus" NOT NULL DEFAULT 'PENDING',
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SplitExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SplitAllocation" (
    "id" UUID NOT NULL,
    "executionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "ruleId" UUID NOT NULL,
    "ruleName" TEXT NOT NULL,
    "destinationType" "SplitDestinationType" NOT NULL,
    "walletId" UUID,
    "beneficiaryId" UUID,
    "destinationName" TEXT NOT NULL,
    "method" "AllocationMethod" NOT NULL,
    "fixedAmount" BIGINT,
    "percentageBps" INTEGER,
    "priority" INTEGER NOT NULL,
    "requestedAmount" BIGINT NOT NULL,
    "allocatedAmount" BIGINT NOT NULL DEFAULT 0,
    "availableBefore" BIGINT NOT NULL,
    "status" "AllocationStatus" NOT NULL,
    "skipReason" "SkipReason",
    "reasonDetail" TEXT,
    "transactionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SplitAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transfer" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "allocationId" UUID NOT NULL,
    "beneficiaryId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "sourceWalletReference" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "feeReserved" BIGINT NOT NULL DEFAULT 0,
    "fee" BIGINT,
    "bankCode" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountNumberEncrypted" TEXT NOT NULL,
    "accountNumberMasked" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "narration" TEXT NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'QUEUED',
    "outcomeUncertain" BOOLEAN NOT NULL DEFAULT false,
    "providerTransferId" TEXT,
    "providerStatus" TEXT,
    "failureReason" TEXT,
    "transactionId" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferAttempt" (
    "id" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "providerStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransferAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SplitExecution_reference_key" ON "SplitExecution"("reference");

-- CreateIndex
CREATE INDEX "SplitExecution_userId_createdAt_idx" ON "SplitExecution"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SplitAllocation_transactionId_key" ON "SplitAllocation"("transactionId");

-- CreateIndex
CREATE INDEX "SplitAllocation_ruleId_createdAt_idx" ON "SplitAllocation"("ruleId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SplitAllocation_executionId_position_key" ON "SplitAllocation"("executionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_allocationId_key" ON "Transfer"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_reference_key" ON "Transfer"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_transactionId_key" ON "Transfer"("transactionId");

-- CreateIndex
CREATE INDEX "Transfer_status_lastCheckedAt_idx" ON "Transfer"("status", "lastCheckedAt");

-- CreateIndex
CREATE INDEX "Transfer_beneficiaryId_createdAt_idx" ON "Transfer"("beneficiaryId", "createdAt");

-- CreateIndex
CREATE INDEX "TransferAttempt_transferId_createdAt_idx" ON "TransferAttempt"("transferId", "createdAt");

-- AddForeignKey
ALTER TABLE "SplitExecution" ADD CONSTRAINT "SplitExecution_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitExecution" ADD CONSTRAINT "SplitExecution_salaryPaymentId_fkey" FOREIGN KEY ("salaryPaymentId") REFERENCES "SalaryPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitAllocation" ADD CONSTRAINT "SplitAllocation_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "SplitExecution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitAllocation" ADD CONSTRAINT "SplitAllocation_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "SplitRule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitAllocation" ADD CONSTRAINT "SplitAllocation_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "SplitAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_beneficiaryId_fkey" FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferAttempt" ADD CONSTRAINT "TransferAttempt_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- At most one automatic split per salary payment, and per user per pay cycle
-- (PRD FR-18/FR-28). Manual runs (Run Now) are not limited.
CREATE UNIQUE INDEX "SplitExecution_auto_payment_key"
  ON "SplitExecution"("salaryPaymentId") WHERE "trigger" = 'AUTO';
CREATE UNIQUE INDEX "SplitExecution_auto_cycle_key"
  ON "SplitExecution"("userId", "payCycle") WHERE "trigger" = 'AUTO';

-- Database-level guards on amounts (the application computes these too).
ALTER TABLE "SplitExecution"
  ADD CONSTRAINT "SplitExecution_amounts_non_negative" CHECK (
    "baseAmount" >= 0 AND "availableAmount" >= 0 AND "totalToWallets" >= 0 AND
    "totalToBeneficiaries" >= 0 AND "totalFees" >= 0 AND "remainingAmount" >= 0
  ),
  ADD CONSTRAINT "SplitExecution_auto_has_payment" CHECK (
    "trigger" <> 'AUTO' OR ("salaryPaymentId" IS NOT NULL AND "payCycle" IS NOT NULL)
  );

ALTER TABLE "SplitAllocation"
  ADD CONSTRAINT "SplitAllocation_amounts_non_negative" CHECK (
    "requestedAmount" >= 0 AND "allocatedAmount" >= 0 AND "availableBefore" >= 0
  ),
  ADD CONSTRAINT "SplitAllocation_skip_has_reason" CHECK (
    ("status" = 'SKIPPED') = ("skipReason" IS NOT NULL)
  ),
  ADD CONSTRAINT "SplitAllocation_never_partial" CHECK (
    "allocatedAmount" = 0 OR "allocatedAmount" = "requestedAmount"
  );

ALTER TABLE "Transfer"
  ADD CONSTRAINT "Transfer_amounts" CHECK (
    "amount" > 0 AND "feeReserved" >= 0 AND ("fee" IS NULL OR "fee" >= 0)
  );
