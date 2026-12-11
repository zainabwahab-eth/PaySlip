-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "BeneficiaryCategory" ADD VALUE 'EMERGENCY';
ALTER TYPE "BeneficiaryCategory" ADD VALUE 'FOOD_AND_DRINKS';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "customerNumber" SERIAL NOT NULL;

-- AlterTable
ALTER TABLE "Wallet" ADD COLUMN     "color" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_customerNumber_key" ON "User"("customerNumber");


ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_color_hex" CHECK ("color" IS NULL OR "color" ~ '^#[0-9A-F]{6}$');
