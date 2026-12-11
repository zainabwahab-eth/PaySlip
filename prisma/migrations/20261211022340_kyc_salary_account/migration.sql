-- CreateEnum
CREATE TYPE "IdType" AS ENUM ('NIN', 'BVN');

-- CreateEnum
CREATE TYPE "KycStepStatus" AS ENUM ('PENDING', 'PASSED', 'FAILED');

-- CreateEnum
CREATE TYPE "SalaryAccountStatus" AS ENUM ('PENDING', 'ACTIVE', 'FAILED');

-- CreateTable
CREATE TABLE "KycVerification" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "idType" "IdType" NOT NULL,
    "idNumberEncrypted" TEXT NOT NULL,
    "idNumberMasked" TEXT NOT NULL,
    "idNumberHash" TEXT NOT NULL,
    "status" "KycStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "identityStatus" "KycStepStatus" NOT NULL DEFAULT 'PENDING',
    "identityVerifiedAt" TIMESTAMP(3),
    "livenessStatus" "KycStepStatus" NOT NULL DEFAULT 'PENDING',
    "livenessAttempts" INTEGER NOT NULL DEFAULT 0,
    "livenessProbability" DOUBLE PRECISION,
    "faceMatchConfidence" DOUBLE PRECISION,
    "livenessVerifiedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KycVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryAccount" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'HEPAID',
    "providerReference" TEXT NOT NULL,
    "providerWalletId" TEXT,
    "status" "SalaryAccountStatus" NOT NULL DEFAULT 'PENDING',
    "bankName" TEXT,
    "accountNumber" TEXT,
    "accountName" TEXT,
    "accounts" JSONB,
    "failureReason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "provisionedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalaryAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KycVerification_userId_key" ON "KycVerification"("userId");

-- CreateIndex
CREATE INDEX "KycVerification_idNumberHash_status_idx" ON "KycVerification"("idNumberHash", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryAccount_userId_key" ON "SalaryAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryAccount_providerReference_key" ON "SalaryAccount"("providerReference");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryAccount_providerWalletId_key" ON "SalaryAccount"("providerWalletId");

-- CreateIndex
CREATE INDEX "SalaryAccount_status_idx" ON "SalaryAccount"("status");

-- AddForeignKey
ALTER TABLE "KycVerification" ADD CONSTRAINT "KycVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryAccount" ADD CONSTRAINT "SalaryAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
