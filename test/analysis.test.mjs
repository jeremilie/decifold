import assert from 'node:assert/strict';
import test from 'node:test';
import { compareScenario, criticalPath, evaluateRule, weightedProgress } from '../src/analysis.ts';

test('requires equal known calendar dates for a date equality rule', () => {
  const rule = { kind: 'DATE_EQUAL', left: 'launch', right: 'handoff' };
  assert.deepEqual(evaluateRule(rule, { dates: { launch: '2026-12-03', handoff: '2026-12-03' } }).actual,
    ['2026-12-03', '2026-12-03']);
  assert.equal(evaluateRule(rule, { dates: { launch: '2026-12-03', handoff: '2026-12-03' } }).outcome, 'PASS');
  assert.equal(evaluateRule(rule, { dates: { launch: '2026-12-03', handoff: '2026-12-04' } }).outcome, 'FAIL');
  assert.equal(evaluateRule(rule, { dates: { launch: '2026-02-30', handoff: '2026-12-04' } }).outcome, 'UNKNOWN');
});

test('compares budget thresholds in matching currencies and identifies incompatible evidence', () => {
  const rule = { kind: 'BUDGET_MAX', target: 'launch', amount: 100_000, currency: 'USD' };
  const budgets = { launch: { amount: 125_000, currency: 'USD' } };
  assert.equal(evaluateRule(rule, { budgets }).outcome, 'FAIL');
  assert.equal(evaluateRule({ ...rule, kind: 'BUDGET_MIN' }, { budgets }).outcome, 'PASS');
  const incompatible = evaluateRule({ ...rule, currency: 'EUR' }, { budgets });
  assert.equal(incompatible.outcome, 'UNKNOWN');
  assert.deepEqual(incompatible.actual, { amount: 125_000, currency: 'USD' });
  assert.deepEqual(incompatible.evidence.entities, ['launch']);
});

test('evaluates inclusive numeric limits only when recorded units are compatible', () => {
  const rule = { kind: 'NUMBER_MAX', target: 'release', amount: 20, unit: 'people' };
  const numbers = { release: { amount: 20, unit: 'people' } };
  assert.equal(evaluateRule(rule, { numbers }).outcome, 'PASS');
  assert.equal(evaluateRule({ ...rule, amount: 19 }, { numbers }).outcome, 'FAIL');
  assert.equal(evaluateRule({ ...rule, kind: 'NUMBER_MIN', amount: 21 }, { numbers }).outcome, 'FAIL');
  assert.equal(evaluateRule({ ...rule, unit: 'hours' }, { numbers }).outcome, 'UNKNOWN');
  assert.equal(evaluateRule({ ...rule, unit: undefined }, { numbers }).outcome, 'UNKNOWN');
  assert.equal(evaluateRule(rule, { numbers: { release: { amount: NaN, unit: 'people' } } }).outcome, 'UNKNOWN');
});

test('accepts completion from current confirmed evidence only', () => {
  const rule = { kind: 'COMPLETION_REQUIRED', target: 'approval' };
  const assess = (state, source, confirmed) => evaluateRule(rule, { completion: { approval: { state, source, confirmed } } });
  assert.equal(assess('COMPLETED', 'LOCAL', true).outcome, 'PASS');
  assert.equal(assess('COMPLETED', 'JIRA', false).outcome, 'UNKNOWN');
  assert.equal(assess('COMPLETED', 'JIRA', true).outcome, 'PASS');
  assert.equal(assess('NOT_STARTED', 'LOCAL', true).outcome, 'FAIL');
  assert.equal(assess('CANCELLED', 'LOCAL', true).outcome, 'FAIL');
  assert.equal(assess('UNKNOWN', 'JIRA', true).outcome, 'UNKNOWN');
  assert.equal(assess('COMPLETED', undefined, true).outcome, 'UNKNOWN');
  assert.equal(assess('UNMAPPED', 'JIRA', true).outcome, 'UNKNOWN');
});

test('detects two active mutually exclusive decisions and surfaces unknown activation', () => {
  const rule = { kind: 'MUTUALLY_EXCLUSIVE', left: 'launch', right: 'defer' };
  assert.equal(evaluateRule(rule, { activeDecisions: { launch: true, defer: true } }).outcome, 'FAIL');
  assert.equal(evaluateRule(rule, { activeDecisions: { launch: true, defer: false } }).outcome, 'PASS');
  assert.equal(evaluateRule(rule, { activeDecisions: { launch: true } }).outcome, 'UNKNOWN');
});

test('counts distinct eligible designated reviewers', () => {
  const rule = { kind: 'REVIEWER_MIN', count: 2 };
  assert.equal(evaluateRule(rule, {}).outcome, 'UNKNOWN');
  assert.equal(evaluateRule(rule, { reviewers: ['a', 'a'] }).outcome, 'FAIL');
  assert.equal(evaluateRule(rule, { reviewers: ['a', 'b'] }).outcome, 'PASS');
});

test('compares unique impacts, known values, proven conflicts, and dependency arcs', () => {
  const start = { predecessor: 'draft', successor: 'review' };
  const replacement = { predecessor: 'test', successor: 'review' };
  const report = compareScenario({
    affected: [{ id: 'a', kind: 'ACTION', stakeholder: 'owner' }],
    constraints: [{ id: 'budget', outcome: 'PASS' }, { id: 'date', outcome: 'FAIL' }, { id: 'lost', outcome: 'FAIL' }],
    date: '2026-12-03', budget: { amount: 9000, currency: 'USD' }, dependencies: [start]
  }, {
    affected: [{ id: 'a', kind: 'ACTION', stakeholder: 'owner' }, { id: 'a', kind: 'ACTION', stakeholder: 'owner' },
      { id: 'm', kind: 'MILESTONE', stakeholder: 'owner' }, { id: 'd', kind: 'DECISION', stakeholder: 'reviewer' }],
    constraints: [{ id: 'date', outcome: 'PASS' }, { id: 'budget', outcome: 'FAIL' }, { id: 'lost', outcome: 'UNKNOWN' }],
    date: '2026-12-05', budget: { amount: 10000, currency: 'USD' }, dependencies: [replacement, replacement]
  });
  assert.deepEqual(report.proposedCounts, { actions: 1, decisions: 1, entities: 3, milestones: 1, stakeholders: 2 });
  assert.deepEqual(report.date, { before: '2026-12-03', after: '2026-12-05', deltaDays: 2 });
  assert.deepEqual(report.budget, { before: 9000, after: 10000, delta: 1000, currency: 'USD' });
  assert.deepEqual(report.conflicts, { introduced: ['budget'], resolved: ['date'], unknown: ['lost'] });
  assert.deepEqual(report.dependencies, { added: [replacement], removed: [start] });
});

test('leaves date or budget deltas unknown when inputs are missing or incompatible', () => {
  const baseline = { affected: [], constraints: [], date: '2026-12-03', budget: { amount: 9000, currency: 'USD' } };
  const proposed = { affected: [], constraints: [], budget: { amount: 10000, currency: 'EUR' } };
  const report = compareScenario(baseline, proposed);
  assert.equal(report.date, null);
  assert.equal(report.budget, null);
});

test('calculates the longest explicitly timed path and relative action starts', () => {
  const actions = [{ id: 'review', durationDays: 2 }, { id: 'fast', durationDays: 1 },
    { id: 'deploy', durationDays: 1 }, { id: 'prepare', durationDays: 3 }];
  const dependencies = [{ predecessor: 'prepare', successor: 'review' },
    { predecessor: 'fast', successor: 'review' }, { predecessor: 'review', successor: 'deploy' },
    { predecessor: 'review', successor: 'deploy' }];
  const result = criticalPath(actions, dependencies);
  assert.equal(result.status, 'KNOWN');
  assert.equal(result.durationDays, 6);
  assert.deepEqual(result.path, ['prepare', 'review', 'deploy']);
  assert.deepEqual(result.schedule.find(({ id }) => id === 'review'), { id: 'review', earliestStartDays: 3, earliestFinishDays: 5 });
  assert.deepEqual(criticalPath([...actions].reverse(), [...dependencies].reverse()), result);
});

test('reports missing duration, missing records, and dependency cycles without producing a path', () => {
  assert.deepEqual(criticalPath([{ id: 'a', durationDays: 0 }], []), { status: 'UNKNOWN', reason: 'MISSING_DURATION', ids: ['a'] });
  assert.deepEqual(criticalPath([{ id: 'a', durationDays: 1 }], [{ predecessor: 'a', successor: 'b' }]),
    { status: 'UNKNOWN', reason: 'MISSING_ACTION', ids: ['b'] });
  assert.deepEqual(criticalPath([{ id: 'a', durationDays: 1 }, { id: 'b', durationDays: 2 }],
    [{ predecessor: 'a', successor: 'b' }, { predecessor: 'b', successor: 'a' }]),
    { status: 'UNKNOWN', reason: 'CYCLE', ids: ['a', 'b'] });
});

test('weighted progress keeps unknown statuses in the denominator and deduplicates eligible actions', () => {
  const finished = { id: 'finished', weight: 2, status: 'COMPLETED' };
  const result = weightedProgress([finished, finished, { id: 'unknown', weight: 3, status: 'UNKNOWN' },
    { id: 'cancelled', weight: 10, status: 'CANCELLED' }, { id: 'archived', weight: 10, status: 'IN_PROGRESS', archived: true }]);
  assert.deepEqual(result, { eligible: 2, unknownStatuses: 1, missingWeightIds: [], completedWeight: 2, totalWeight: 5, fraction: 0.4 });
});

test('weighted progress requires an explicit positive weight for every eligible action', () => {
  const result = weightedProgress([{ id: 'g', weight: 1, status: 'COMPLETED' },
    { id: 'a', weight: 0, status: 'BLOCKED' }, { id: 'b', status: 'NOT_STARTED' }]);
  assert.deepEqual(result.missingWeightIds, ['a', 'b']);
  assert.equal(result.totalWeight, null);
  assert.equal(result.fraction, null);
  assert.equal(weightedProgress([]).fraction, null);
});
