export type RuleOutcome = 'PASS' | 'FAIL' | 'UNKNOWN';
export type RuleMoney = { amount: number; currency: string };
export type RuleNumber = { amount: number; unit: string };
type ExecutionStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' | 'UNKNOWN' | 'CANCELLED';
const knownExecutionStatuses = new Set<ExecutionStatus>(['NOT_STARTED', 'IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'CANCELLED']);

export type GeneralRule =
  | { kind: 'DATE_EQUAL'; left: string; right: string }
  | { kind: 'BUDGET_MIN' | 'BUDGET_MAX'; target: string; amount: number; currency: string }
  | { kind: 'NUMBER_MIN' | 'NUMBER_MAX'; target: string; amount: number; unit: string }
  | { kind: 'COMPLETION_REQUIRED'; target: string }
  | { kind: 'MUTUALLY_EXCLUSIVE'; left: string; right: string }
  | { kind: 'REVIEWER_MIN'; count: number };

export type RuleInputs = {
  dates?: Record<string, string | null>;
  budgets?: Record<string, RuleMoney | null>;
  numbers?: Record<string, RuleNumber | null>;
  completion?: Record<string, { state: ExecutionStatus; source: 'LOCAL' | 'JIRA'; confirmed: boolean } | null>;
  activeDecisions?: Record<string, boolean | null>;
  reviewers?: readonly string[];
};

type RuleValue = string | number | boolean | null | RuleMoney | RuleNumber | readonly (string | boolean | null)[];
export type RuleEvaluation = {
  outcome: RuleOutcome;
  actual: RuleValue;
  expected: RuleValue;
  evidence: { entities: string[]; reason: string; source?: 'LOCAL' | 'JIRA'; confirmed?: boolean };
};

export type Dependency = { predecessor: string; successor: string };
type AffectedEntity = { id: string; kind: 'ACTION' | 'DECISION' | 'MILESTONE'; stakeholder?: string | null };
export type Scenario = {
  affected: readonly AffectedEntity[];
  constraints: readonly { id: string; outcome: RuleOutcome }[];
  date?: string | null;
  budget?: RuleMoney | null;
  dependencies?: readonly Dependency[];
};

type ScenarioCounts = { actions: number; decisions: number; entities: number; milestones: number; stakeholders: number };
type ScenarioComparison = {
  baselineCounts: ScenarioCounts;
  proposedCounts: ScenarioCounts;
  date: { before: string; after: string; deltaDays: number } | null;
  budget: { before: number; after: number; delta: number; currency: string } | null;
  conflicts: { introduced: string[]; resolved: string[]; unknown: string[] };
  dependencies: { added: Dependency[]; removed: Dependency[] };
};

type TimedAction = { id: string; durationDays?: number | null };
type CriticalPathResult =
  | { status: 'KNOWN'; durationDays: number; path: string[]; schedule: { id: string; earliestStartDays: number; earliestFinishDays: number }[] }
  | { status: 'UNKNOWN'; reason: 'NO_ACTIONS' | 'MISSING_ACTION' | 'MISSING_DURATION' | 'CYCLE' | 'INVALID_TOTAL'; ids: string[] };

type WeightedAction = { id: string; weight?: number | null; status: ExecutionStatus; archived?: boolean };
type WeightedProgress = {
  eligible: number;
  unknownStatuses: number;
  missingWeightIds: string[];
  completedWeight: number | null;
  totalWeight: number | null;
  fraction: number | null;
};

function ownValue<T>(records: Record<string, T> | undefined, id: string): T | null {
  return records && Object.hasOwn(records, id) ? records[id] : null;
}

function isCalendarDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function isMoney(value: RuleMoney | null | undefined): value is RuleMoney {
  return Boolean(value && Number.isSafeInteger(value.amount) && value.amount >= 0 && /^[A-Z]{3}$/.test(value.currency));
}

function isPositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function result(pass: boolean | null, actual: RuleValue, expected: RuleValue, entities: string[], reason: string): RuleEvaluation {
  return { outcome: pass === null ? 'UNKNOWN' : pass ? 'PASS' : 'FAIL', actual, expected, evidence: { entities, reason } };
}

export function evaluateRule(rule: GeneralRule, inputs: RuleInputs): RuleEvaluation {
  switch (rule.kind) {
    case 'DATE_EQUAL': {
      const left = ownValue(inputs.dates, rule.left);
      const right = ownValue(inputs.dates, rule.right);
      const known = isCalendarDate(left) && isCalendarDate(right);
      return result(known ? left === right : null, [left, right], 'Equal calendar dates',
        [rule.left, rule.right], known ? 'Compared recorded calendar dates.' : 'A valid calendar date is missing.');
    }
    case 'BUDGET_MIN':
    case 'BUDGET_MAX': {
      const actual = ownValue(inputs.budgets, rule.target);
      const expected = { amount: rule.amount, currency: rule.currency };
      if (!isMoney(actual) || !isMoney(expected)) {
        return result(null, actual, expected, [rule.target], 'A valid budget amount or currency is missing.');
      }
      if (actual.currency !== expected.currency) {
        return result(null, actual, expected, [rule.target], 'The recorded and configured currencies differ.');
      }
      const pass = rule.kind === 'BUDGET_MIN' ? actual.amount >= expected.amount : actual.amount <= expected.amount;
      return result(pass, actual, expected, [rule.target], 'Compared whole minor units in the same currency.');
    }
    case 'NUMBER_MIN':
    case 'NUMBER_MAX': {
      const actual = ownValue(inputs.numbers, rule.target);
      const expected = { amount: rule.amount, unit: rule.unit };
      if (!actual || !Number.isFinite(actual.amount) || !Number.isFinite(expected.amount)
        || typeof actual.unit !== 'string' || !actual.unit.trim() || typeof expected.unit !== 'string' || !expected.unit.trim()) {
        return result(null, actual, expected, [rule.target], 'A finite numeric value or unit is missing.');
      }
      if (actual.unit !== expected.unit) {
        return result(null, actual, expected, [rule.target], 'The recorded and configured units differ.');
      }
      const pass = rule.kind === 'NUMBER_MIN' ? actual.amount >= expected.amount : actual.amount <= expected.amount;
      return result(pass, actual, expected, [rule.target], 'Compared recorded amounts in the same unit.');
    }
    case 'COMPLETION_REQUIRED': {
      const observed = ownValue(inputs.completion, rule.target);
      const known = observed?.confirmed === true && (observed.source === 'LOCAL' || observed.source === 'JIRA')
        && knownExecutionStatuses.has(observed.state);
      const evaluation = result(known ? observed.state === 'COMPLETED' : null, observed?.state ?? null, 'COMPLETED',
        [rule.target], known ? 'Used confirmed execution status.' : 'Current execution status is unconfirmed.');
      if (observed) {
        evaluation.evidence.source = observed.source;
        evaluation.evidence.confirmed = observed.confirmed;
      }
      return evaluation;
    }
    case 'MUTUALLY_EXCLUSIVE': {
      const left = ownValue(inputs.activeDecisions, rule.left);
      const right = ownValue(inputs.activeDecisions, rule.right);
      const known = typeof left === 'boolean' && typeof right === 'boolean';
      return result(known ? !(left && right) : null, [left, right], 'At most one active decision', [rule.left, rule.right],
        known ? 'Checked whether both decisions are active.' : 'At least one decision’s activation is unknown.');
    }
    case 'REVIEWER_MIN': {
      const actual = inputs.reviewers ? new Set(inputs.reviewers).size : null;
      const known = actual !== null && Number.isSafeInteger(rule.count) && rule.count > 0;
      return result(known ? actual >= rule.count : null, actual, rule.count, [],
        known ? 'Counted distinct eligible designated reviewers.' : 'Reviewer eligibility or the required count is unavailable.');
    }
  }
}

function scenarioCounts(affected: Scenario['affected']): ScenarioCounts {
  const entities = new Map(affected.map(item => [item.id, item.kind]));
  const counts = { actions: 0, decisions: 0, entities: entities.size, milestones: 0,
    stakeholders: new Set(affected.flatMap(item => item.stakeholder ? [item.stakeholder] : [])).size };
  for (const kind of entities.values()) {
    if (kind === 'ACTION') counts.actions++;
    if (kind === 'DECISION') counts.decisions++;
    if (kind === 'MILESTONE') counts.milestones++;
  }
  return counts;
}

function dependencyIndex(dependencies: readonly Dependency[] = []) {
  return new Map(dependencies.map(({ predecessor, successor }) =>
    [JSON.stringify([predecessor, successor]), { predecessor, successor }]));
}

function dependencyDifference(current: Map<string, Dependency>, other: Map<string, Dependency>): Dependency[] {
  return [...current.keys()].filter(key => !other.has(key)).sort().map(key => current.get(key)!);
}

export function compareScenario(baseline: Scenario, proposed: Scenario): ScenarioComparison {
  const baselineConstraints = new Map(baseline.constraints.map(({ id, outcome }) => [id, outcome]));
  const introduced = proposed.constraints.filter(({ id, outcome }) => outcome === 'FAIL' && baselineConstraints.get(id) !== 'FAIL');
  const resolved = proposed.constraints.filter(({ id, outcome }) => outcome === 'PASS' && baselineConstraints.get(id) === 'FAIL');
  const unknown = proposed.constraints.filter(({ outcome }) => outcome === 'UNKNOWN');
  const sortedIds = (items: Scenario['constraints']) => [...new Set(items.map(({ id }) => id))].sort();
  const beforeDependencies = dependencyIndex(baseline.dependencies);
  const afterDependencies = dependencyIndex(proposed.dependencies);

  const beforeDate = baseline.date;
  const afterDate = proposed.date;
  const date = isCalendarDate(beforeDate) && isCalendarDate(afterDate)
    ? { before: beforeDate, after: afterDate, deltaDays: (Date.parse(afterDate) - Date.parse(beforeDate)) / 86_400_000 }
    : null;
  const beforeBudget = baseline.budget;
  const afterBudget = proposed.budget;
  const budget = isMoney(beforeBudget) && isMoney(afterBudget) && beforeBudget.currency === afterBudget.currency
    ? { before: beforeBudget.amount, after: afterBudget.amount, delta: afterBudget.amount - beforeBudget.amount, currency: afterBudget.currency }
    : null;

  return {
    baselineCounts: scenarioCounts(baseline.affected), proposedCounts: scenarioCounts(proposed.affected), date, budget,
    conflicts: { introduced: sortedIds(introduced), resolved: sortedIds(resolved), unknown: sortedIds(unknown) },
    dependencies: { added: dependencyDifference(afterDependencies, beforeDependencies), removed: dependencyDifference(beforeDependencies, afterDependencies) }
  };
}

export function criticalPath(actions: readonly TimedAction[], dependencies: readonly Dependency[]): CriticalPathResult {
  const durations = new Map<string, number | null>();
  for (const { id, durationDays } of actions) {
    const duration = isPositive(durationDays) ? durationDays : null;
    durations.set(id, durations.has(id) && durations.get(id) !== duration ? null : duration);
  }
  const ids = [...durations.keys()].sort();
  const missing = new Set<string>();
  const successors = new Map(ids.map(id => [id, [] as string[]]));
  const incoming = new Map(ids.map(id => [id, 0]));
  const arcs = dependencyIndex(dependencies);
  for (const { predecessor, successor } of arcs.values()) {
    if (!durations.has(predecessor)) missing.add(predecessor);
    if (!durations.has(successor)) missing.add(successor);
    if (!durations.has(predecessor) || !durations.has(successor)) continue;
    successors.get(predecessor)!.push(successor);
    incoming.set(successor, incoming.get(successor)! + 1);
  }
  if (missing.size) return { status: 'UNKNOWN', reason: 'MISSING_ACTION', ids: [...missing].sort() };
  if (!ids.length) return { status: 'UNKNOWN', reason: 'NO_ACTIONS', ids: [] };
  const missingDuration = ids.filter(id => durations.get(id) === null);
  if (missingDuration.length) return { status: 'UNKNOWN', reason: 'MISSING_DURATION', ids: missingDuration };

  const starts = new Map(ids.map(id => [id, 0]));
  const prior = new Map<string, string>();
  const ready = ids.filter(id => incoming.get(id) === 0);
  let durationDays = 0;
  let last = '';
  for (let index = 0; index < ready.length; index++) {
    const id = ready[index];
    const finish = starts.get(id)! + durations.get(id)!;
    if (!Number.isFinite(finish)) return { status: 'UNKNOWN', reason: 'INVALID_TOTAL', ids: [id] };
    if (finish > durationDays) {
      durationDays = finish;
      last = id;
    }
    for (const successor of successors.get(id)!.sort()) {
      if (starts.get(successor)! < finish) {
        starts.set(successor, finish);
        prior.set(successor, id);
      }
      const count = incoming.get(successor)! - 1;
      incoming.set(successor, count);
      if (count === 0) ready.push(successor);
    }
  }
  if (ready.length !== ids.length) {
    return { status: 'UNKNOWN', reason: 'CYCLE', ids: ids.filter(id => incoming.get(id)! > 0) };
  }
  const path = [last];
  while (prior.has(last)) {
    last = prior.get(last)!;
    path.push(last);
  }
  const schedule = ids.map(id => ({ id, earliestStartDays: starts.get(id)!, earliestFinishDays: starts.get(id)! + durations.get(id)! }));
  return { status: 'KNOWN', durationDays, path: path.reverse(), schedule };
}

export function weightedProgress(actions: readonly WeightedAction[]): WeightedProgress {
  const eligible = new Map<string, WeightedAction>();
  for (const action of actions) {
    if (action.archived || action.status === 'CANCELLED') continue;
    const previous = eligible.get(action.id);
    eligible.set(action.id, previous ? {
      id: action.id, weight: previous.weight === action.weight ? action.weight : null,
      status: previous.status === action.status ? action.status : 'UNKNOWN'
    } : action);
  }
  const rows = [...eligible.values()].sort((first, second) => first.id.localeCompare(second.id));
  const missingWeightIds: string[] = [];
  let completedWeight = 0;
  let totalWeight = 0;
  let unknownStatuses = 0;
  for (const { id, status, weight } of rows) {
    if (status === 'UNKNOWN') unknownStatuses++;
    if (!isPositive(weight)) {
      missingWeightIds.push(id);
      continue;
    }
    totalWeight += weight;
    if (status === 'COMPLETED') completedWeight += weight;
  }
  const counts = { eligible: rows.length, unknownStatuses, missingWeightIds };
  if (!rows.length || missingWeightIds.length || !Number.isFinite(totalWeight)) {
    return { ...counts, completedWeight: null, totalWeight: null, fraction: null };
  }
  return { ...counts, completedWeight, totalWeight, fraction: completedWeight / totalWeight };
}
