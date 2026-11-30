-- AlterTable
ALTER TABLE "Parlay" ADD COLUMN "auditJson" TEXT;
ALTER TABLE "Parlay" ADD COLUMN "multiplierProvenance" TEXT;

-- AlterTable
ALTER TABLE "ParlayLeg" ADD COLUMN "contractProvenance" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "predictionLogId" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedDirection" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedLine" REAL;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedMarketProb" REAL;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedModelProb" REAL;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedModelVersion" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedModifier" REAL;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedModifierProvenance" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedPlayerName" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedPropType" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "submittedTeam" TEXT;
ALTER TABLE "ParlayLeg" ADD COLUMN "voidReason" TEXT;

-- Every leg saved before the freeze: its contract was not captured at submission.
UPDATE "ParlayLeg" SET "contractProvenance" = 'legacy_unfrozen' WHERE "contractProvenance" IS NULL;
