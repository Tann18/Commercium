import { describe, it, expect, beforeAll } from 'vitest';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { ActivityMonitoringDAL } from '../../src/server/dal/activity-monitoring';
import { AnnouncementDAL } from '../../src/server/dal/announcement';
import { CriterionAggregationType, JudgeAggregationType } from '@prisma/client';
import { ValidationError } from '../../src/server/dal/types';

describe('Backend Correctness & Hardening Regression Suite', () => {
  describe('1. Banker’s Rounding (IEEE 754 Round-Half-to-Even) Invariants', () => {
    it('rounds exact half ties to the nearest even integer', () => {
      expect(ScoringEngine.roundHalfEven(0.5, 0)).toBe(0);
      expect(ScoringEngine.roundHalfEven(1.5, 0)).toBe(2);
      expect(ScoringEngine.roundHalfEven(2.5, 0)).toBe(2);
      expect(ScoringEngine.roundHalfEven(3.5, 0)).toBe(4);
      expect(ScoringEngine.roundHalfEven(4.5, 0)).toBe(4);
      expect(ScoringEngine.roundHalfEven(5.5, 0)).toBe(6);
    });

    it('correctly handles negative numbers with round-half-even symmetry', () => {
      expect(ScoringEngine.roundHalfEven(-0.5, 0)).toBe(-0);
      expect(ScoringEngine.roundHalfEven(-1.5, 0)).toBe(-2);
      expect(ScoringEngine.roundHalfEven(-2.5, 0)).toBe(-2);
      expect(ScoringEngine.roundHalfEven(-3.5, 0)).toBe(-4);
    });

    it('handles decimal precision ties (2 decimals, 1 decimal)', () => {
      // 2.45 with 1 decimal -> 2.4 (24 is even)
      expect(ScoringEngine.roundHalfEven(2.45, 1)).toBe(2.4);
      // 2.55 with 1 decimal -> 2.6 (26 is even)
      expect(ScoringEngine.roundHalfEven(2.55, 1)).toBe(2.6);

      // 12.345 with 2 decimals -> 12.34 (1234 is even)
      expect(ScoringEngine.roundHalfEven(12.345, 2)).toBe(12.34);
      // 12.355 with 2 decimals -> 12.36 (1236 is even)
      expect(ScoringEngine.roundHalfEven(12.355, 2)).toBe(12.36);
    });

    it('handles zero and non-half values without distortion', () => {
      expect(ScoringEngine.roundHalfEven(0, 2)).toBe(0);
      expect(ScoringEngine.roundHalfEven(2.44, 1)).toBe(2.4);
      expect(ScoringEngine.roundHalfEven(2.46, 1)).toBe(2.5);
    });
  });

  describe('2. Criterion Score Aggregation & Strict Bound Enforcement', () => {
    const criteria = [
      { id: 'crit-1', maxMarks: 25, weight: 1.0 },
      { id: 'crit-2', maxMarks: 25, weight: 2.0 },
      { id: 'crit-3', maxMarks: 50, weight: 1.0 },
    ];

    it('accurately calculates SUM aggregation', () => {
      const scores = [
        { criterionId: 'crit-1', scoreAwarded: 20 },
        { criterionId: 'crit-2', scoreAwarded: 22 },
        { criterionId: 'crit-3', scoreAwarded: 45 },
      ];
      const total = ScoringEngine.aggregateCriterionScores(
        scores,
        criteria,
        CriterionAggregationType.SUM
      );
      expect(total).toBe(87);
    });

    it('accurately calculates WEIGHTED_AVERAGE aggregation', () => {
      // crit-1: 20 * 1.0 = 20
      // crit-2: 20 * 2.0 = 40
      // crit-3: 40 * 1.0 = 40
      // total weight = 4.0; weighted sum = 100; avg = 25
      const scores = [
        { criterionId: 'crit-1', scoreAwarded: 20 },
        { criterionId: 'crit-2', scoreAwarded: 20 },
        { criterionId: 'crit-3', scoreAwarded: 40 },
      ];
      const avg = ScoringEngine.aggregateCriterionScores(
        scores,
        criteria,
        CriterionAggregationType.WEIGHTED_AVERAGE
      );
      expect(avg).toBe(25);
    });

    it('rejects scores that exceed criterion maxMarks', () => {
      const scores = [
        { criterionId: 'crit-1', scoreAwarded: 26 }, // exceeds 25
        { criterionId: 'crit-2', scoreAwarded: 20 },
        { criterionId: 'crit-3', scoreAwarded: 40 },
      ];
      expect(() =>
        ScoringEngine.aggregateCriterionScores(scores, criteria, CriterionAggregationType.SUM)
      ).toThrow(/out of bounds/i);
    });

    it('rejects negative criterion scores', () => {
      const scores = [
        { criterionId: 'crit-1', scoreAwarded: -1 },
        { criterionId: 'crit-2', scoreAwarded: 20 },
        { criterionId: 'crit-3', scoreAwarded: 40 },
      ];
      expect(() =>
        ScoringEngine.aggregateCriterionScores(scores, criteria, CriterionAggregationType.SUM)
      ).toThrow(/out of bounds/i);
    });

    it('rejects incomplete evaluations with missing criteria', () => {
      const scores = [
        { criterionId: 'crit-1', scoreAwarded: 20 },
        // missing crit-2 and crit-3
      ];
      expect(() =>
        ScoringEngine.aggregateCriterionScores(scores, criteria, CriterionAggregationType.SUM)
      ).toThrow(/missing criterion score/i);
    });
  });

  describe('3. Judge Score Aggregation & Deduplication Invariants', () => {
    it('deduplicates duplicate judge submissions by judgeId', () => {
      const judgeScores = [
        { judgeId: 'judge-1', score: 85 },
        { judgeId: 'judge-1', score: 95 }, // Duplicate attempt from same judge
        { judgeId: 'judge-2', score: 90 },
      ];
      // Expected deduplicated: judge-1 (85), judge-2 (90) -> avg = 87.5
      const result = ScoringEngine.aggregateJudgeScores(
        judgeScores,
        JudgeAggregationType.AVERAGE
      );
      expect(result.finalScore).toBe(87.5);
    });

    it('falls back to arithmetic mean when judge count < 5 for TRIMMED_MEAN', () => {
      const judgeScores = [
        { judgeId: 'j1', score: 70 },
        { judgeId: 'j2', score: 80 },
        { judgeId: 'j3', score: 90 },
      ];
      const result = ScoringEngine.aggregateJudgeScores(
        judgeScores,
        JudgeAggregationType.TRIMMED_MEAN
      );
      // Avg: (70 + 80 + 90) / 3 = 80; no trimming
      expect(result.finalScore).toBe(80);
      expect(result.trimmedJudgeIds.size).toBe(0);
    });

    it('correctly trims highest and lowest scores with >= 5 judges and breaks ties by judgeId', () => {
      const judgeScores = [
        { judgeId: 'judge-a', score: 50 }, // min -> trimmed
        { judgeId: 'judge-b', score: 80 },
        { judgeId: 'judge-c', score: 80 },
        { judgeId: 'judge-d', score: 85 },
        { judgeId: 'judge-e', score: 100 }, // max -> trimmed
      ];
      const result = ScoringEngine.aggregateJudgeScores(
        judgeScores,
        JudgeAggregationType.TRIMMED_MEAN
      );
      // Trimmed: judge-a and judge-e
      expect(result.trimmedJudgeIds.has('judge-a')).toBe(true);
      expect(result.trimmedJudgeIds.has('judge-e')).toBe(true);
      // Remaining: 80, 80, 85 -> sum = 245 -> avg = 81.67
      expect(result.finalScore).toBe(81.67);
    });
  });

  describe('4. Privacy-Conscious Browser Telemetry Event Boundaries', () => {
    it('permits authorized visibility and focus events', () => {
      expect(ActivityMonitoringDAL.validateEventType('VISIBILITY_HIDDEN')).toBe('VISIBILITY_HIDDEN');
      expect(ActivityMonitoringDAL.validateEventType('VISIBILITY_VISIBLE')).toBe('VISIBILITY_VISIBLE');
      expect(ActivityMonitoringDAL.validateEventType('WINDOW_BLUR')).toBe('WINDOW_BLUR');
      expect(ActivityMonitoringDAL.validateEventType('WINDOW_FOCUS')).toBe('WINDOW_FOCUS');
    });

    it('strictly forbids keylogging, screen capture, clipboard, and audio tracking', () => {
      expect(() => ActivityMonitoringDAL.validateEventType('KEYLOGGER')).toThrow(ValidationError);
      expect(() => ActivityMonitoringDAL.validateEventType('SCREEN_CAPTURE')).toThrow(ValidationError);
      expect(() => ActivityMonitoringDAL.validateEventType('CLIPBOARD_PASTE')).toThrow(ValidationError);
      expect(() => ActivityMonitoringDAL.validateEventType('MICROPHONE')).toThrow(ValidationError);
      expect(() => ActivityMonitoringDAL.validateEventType('MOUSE_CLICK_POSITION')).toThrow(ValidationError);
    });
  });

  describe('5. Shared Database Rate Limiting Engine Boundaries', () => {
    it('enforces atomic recordFailure and window reset', async () => {
      const testKey = `test:ip:10.99.${Date.now()}`;
      const status1 = await RateLimiter.recordFailure(testKey, 3, 60);
      expect(status1.attempts).toBe(1);
      expect(status1.remaining).toBe(2);
      expect(status1.allowed).toBe(true);

      const status2 = await RateLimiter.recordFailure(testKey, 3, 60);
      expect(status2.attempts).toBe(2);
      expect(status2.remaining).toBe(1);
      expect(status2.allowed).toBe(true);

      const status3 = await RateLimiter.recordFailure(testKey, 3, 60);
      expect(status3.attempts).toBe(3);
      expect(status3.remaining).toBe(0);
      expect(status3.allowed).toBe(true);

      const status4 = await RateLimiter.recordFailure(testKey, 3, 60);
      expect(status4.attempts).toBe(4);
      expect(status4.remaining).toBe(0);
      expect(status4.allowed).toBe(false);

      // Clean up
      await RateLimiter.resetKey(testKey);
      const postReset = await RateLimiter.checkLimit(testKey, 3, 60);
      expect(postReset.attempts).toBe(0);
      expect(postReset.remaining).toBe(3);
      expect(postReset.allowed).toBe(true);
    });
  });
});
