-- AlterTable
ALTER TABLE "User" ADD COLUMN     "employerName" TEXT,
ADD COLUMN     "monthlySalaryAmount" BIGINT;


ALTER TABLE "User" ADD CONSTRAINT "User_monthlySalaryAmount_positive" CHECK ("monthlySalaryAmount" IS NULL OR "monthlySalaryAmount" > 0);
