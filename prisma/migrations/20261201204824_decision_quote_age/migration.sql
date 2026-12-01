-- AlterTable
ALTER TABLE "ParlayLeg" ADD COLUMN "decisionAt" DATETIME;
ALTER TABLE "ParlayLeg" ADD COLUMN "quoteAgeAtDecisionMs" INTEGER;

-- AlterTable
ALTER TABLE "Pick" ADD COLUMN "decisionAt" DATETIME;
ALTER TABLE "Pick" ADD COLUMN "quoteAgeAtDecisionMs" INTEGER;
