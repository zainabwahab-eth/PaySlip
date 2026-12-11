-- CreateEnum
CREATE TYPE "WalletCategory" AS ENUM ('SAVINGS', 'EMERGENCY', 'RENT', 'BILLS', 'EDUCATION', 'TRAVEL', 'INVESTMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "WalletStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BeneficiaryCategory" AS ENUM ('FAMILY', 'PERSONAL', 'RENT', 'UTILITIES', 'EDUCATION', 'BILLS', 'OTHER');

-- CreateEnum
CREATE TYPE "SplitDestinationType" AS ENUM ('WALLET', 'BENEFICIARY');

-- CreateEnum
CREATE TYPE "AllocationMethod" AS ENUM ('FIXED', 'PERCENTAGE');

-- CreateEnum
CREATE TYPE "SplitRuleStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED');

-- CreateTable
CREATE TABLE "Wallet" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "WalletCategory" NOT NULL,
    "targetAmount" BIGINT,
    "description" TEXT,
    "status" "WalletStatus" NOT NULL DEFAULT 'ACTIVE',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Beneficiary" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "BeneficiaryCategory" NOT NULL,
    "bankCode" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountNumberEncrypted" TEXT NOT NULL,
    "accountNumberMasked" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "narration" TEXT,
    "resolvedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Beneficiary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SplitRule" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "destinationType" "SplitDestinationType" NOT NULL,
    "walletId" UUID,
    "beneficiaryId" UUID,
    "method" "AllocationMethod" NOT NULL,
    "fixedAmount" BIGINT,
    "percentageBps" INTEGER,
    "priority" INTEGER NOT NULL,
    "status" "SplitRuleStatus" NOT NULL DEFAULT 'DRAFT',
    "activatedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SplitRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Wallet_userId_status_createdAt_idx" ON "Wallet"("userId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Beneficiary_userId_deletedAt_createdAt_idx" ON "Beneficiary"("userId", "deletedAt", "createdAt");

-- CreateIndex
CREATE INDEX "SplitRule_userId_deletedAt_priority_createdAt_idx" ON "SplitRule"("userId", "deletedAt", "priority", "createdAt");

-- AddForeignKey
ALTER TABLE "LedgerAccount" ADD CONSTRAINT "LedgerAccount_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Beneficiary" ADD CONSTRAINT "Beneficiary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitRule" ADD CONSTRAINT "SplitRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitRule" ADD CONSTRAINT "SplitRule_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SplitRule" ADD CONSTRAINT "SplitRule_beneficiaryId_fkey" FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One live rule per destination. Partial, so a destination can get a new rule
-- after its old rule is deleted (the deleted rule keeps its history).
CREATE UNIQUE INDEX "SplitRule_walletId_live_key"
  ON "SplitRule"("walletId") WHERE "deletedAt" IS NULL AND "walletId" IS NOT NULL;
CREATE UNIQUE INDEX "SplitRule_beneficiaryId_live_key"
  ON "SplitRule"("beneficiaryId") WHERE "deletedAt" IS NULL AND "beneficiaryId" IS NOT NULL;

-- Database-level guards (the application validates these too).
ALTER TABLE "SplitRule"
  ADD CONSTRAINT "SplitRule_destination_matches_type" CHECK (
    ("destinationType" = 'WALLET' AND "walletId" IS NOT NULL AND "beneficiaryId" IS NULL) OR
    ("destinationType" = 'BENEFICIARY' AND "beneficiaryId" IS NOT NULL AND "walletId" IS NULL)
  ),
  ADD CONSTRAINT "SplitRule_value_matches_method" CHECK (
    ("method" = 'FIXED' AND "fixedAmount" > 0 AND "percentageBps" IS NULL) OR
    ("method" = 'PERCENTAGE' AND "percentageBps" BETWEEN 1 AND 10000 AND "fixedAmount" IS NULL)
  ),
  ADD CONSTRAINT "SplitRule_priority_range" CHECK ("priority" BETWEEN 1 AND 10);

ALTER TABLE "Wallet"
  ADD CONSTRAINT "Wallet_target_positive" CHECK ("targetAmount" IS NULL OR "targetAmount" > 0);
