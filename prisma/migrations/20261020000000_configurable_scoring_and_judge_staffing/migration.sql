-- Migration: 20261020000000_configurable_scoring_and_judge_staffing
-- Package: RR-03 Event Scoring Configuration & Judge Staffing (PD-03 & PD-04)

-- 1. Extend JudgeAggregationType Enum
ALTER TYPE "JudgeAggregationType" ADD VALUE IF NOT EXISTS 'SUM';
ALTER TYPE "JudgeAggregationType" ADD VALUE IF NOT EXISTS 'WEIGHTED_AVERAGE';

-- 2. Create TieBreakerPolicy Enum
DO $$ BEGIN
  CREATE TYPE "TieBreakerPolicy" AS ENUM ('STANDARD_COMPETITION', 'DENSE', 'CRITERION_PRIORITY', 'ALPHABETICAL_STRICT');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 3. Extend Round with required judge count and multi-round weight
ALTER TABLE "Round" ADD COLUMN IF NOT EXISTS "requiredJudgeCount" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Round" ADD COLUMN IF NOT EXISTS "weight" DECIMAL(5, 2) NOT NULL DEFAULT 1.0;

-- 4. Extend ScoringRuleVersion with named rubric, tie-breaking policy, priority criterion, and required judge snapshot
ALTER TABLE "ScoringRuleVersion" ADD COLUMN IF NOT EXISTS "rubricName" TEXT NOT NULL DEFAULT 'Default Rubric';
ALTER TABLE "ScoringRuleVersion" ADD COLUMN IF NOT EXISTS "tieBreakerPolicy" "TieBreakerPolicy" NOT NULL DEFAULT 'ALPHABETICAL_STRICT';
ALTER TABLE "ScoringRuleVersion" ADD COLUMN IF NOT EXISTS "priorityCriterionId" TEXT;
ALTER TABLE "ScoringRuleVersion" ADD COLUMN IF NOT EXISTS "requiredJudgeCount" INTEGER NOT NULL DEFAULT 1;

-- 5. Extend JudgeAssignment with judge weight (for weighted judge aggregation)
ALTER TABLE "JudgeAssignment" ADD COLUMN IF NOT EXISTS "weight" DECIMAL(5, 2) NOT NULL DEFAULT 1.0;

-- 6. Named Engine CHECK Constraints
ALTER TABLE "Round" DROP CONSTRAINT IF EXISTS "check_round_required_judges_positive";
ALTER TABLE "Round" ADD CONSTRAINT "check_round_required_judges_positive" CHECK ("requiredJudgeCount" >= 1);

ALTER TABLE "Round" DROP CONSTRAINT IF EXISTS "check_round_weight_non_negative";
ALTER TABLE "Round" ADD CONSTRAINT "check_round_weight_non_negative" CHECK ("weight" >= 0);

ALTER TABLE "ScoringRuleVersion" DROP CONSTRAINT IF EXISTS "check_rule_required_judges_positive";
ALTER TABLE "ScoringRuleVersion" ADD CONSTRAINT "check_rule_required_judges_positive" CHECK ("requiredJudgeCount" >= 1);

ALTER TABLE "JudgeAssignment" DROP CONSTRAINT IF EXISTS "check_judge_assignment_weight_positive";
ALTER TABLE "JudgeAssignment" ADD CONSTRAINT "check_judge_assignment_weight_positive" CHECK ("weight" > 0);
