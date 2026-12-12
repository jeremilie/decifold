import { DomainError } from './domain';

export const MAX_INTAKE_CHARS = 24_000;
const MAX_DRAFTS = 24;
const MAX_WARNINGS = 12;

export type IntakeSource = {kind: 'meetingNotes'} | {kind: 'confluence'; pageId: string};
type Citation = {line: number; excerpt: string};
type DraftField = {value: string; citation: Citation} | {value: null; citation: null};
type DecisionDraft = {statement: DraftField; rationale: DraftField};
type ActionDraft = {summary: DraftField; owner: DraftField; dueDate: DraftField};
export type IntakeDraft = {
  method: 'rules';
  source: IntakeSource;
  decisions: DecisionDraft[];
  actions: ActionDraft[];
  warnings: string[];
  truncated: boolean;
};

const unknown = (): DraftField => ({value: null, citation: null});
const explicitlyUnknown = /^(?:tbd|unknown|unassigned|none|n\/?a|[-–—?])$/i;

function calendarDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function draftMeetingNotes(text: unknown, source: IntakeSource = {kind: 'meetingNotes'}): IntakeDraft {
  if (typeof text !== 'string' || !text.slice(0, MAX_INTAKE_CHARS).trim()) {
    throw new DomainError('Enter meeting notes with a decision or action.');
  }
  const draft: IntakeDraft = {
    method: 'rules', source, decisions: [], actions: [], warnings: [], truncated: text.length > MAX_INTAKE_CHARS,
  };
  const lines = text.slice(0, MAX_INTAKE_CHARS).split(/\r\n|\n|\r/);
  if (draft.truncated) {
    lines.pop();
    draft.warnings.push('Only the first part of the source was reviewed.');
  }

  function warn(message: string) {
    if (draft.warnings.length < MAX_WARNINGS) draft.warnings.push(message);
  }

  type Metadata = 'rationale' | 'owner' | 'dueDate';
  type Candidate = {kind: 'decision'; row: DecisionDraft} | {kind: 'action'; row: ActionDraft};
  let section: Candidate['kind'] | undefined;
  let active: Candidate | undefined;
  let fence: string | undefined;
  const stated = new Map<Metadata, string>();

  function setMetadata(label: string, value: string, citation: Citation) {
    const key = label.startsWith('due') || label === 'deadline' ? 'dueDate' : label;
    if (key !== 'rationale' && key !== 'owner' && key !== 'dueDate') return;
    if (!active || (key === 'rationale') !== (active.kind === 'decision')) return;

    const limit = key === 'rationale' ? 1000 : 160;
    const known = Boolean(value && !explicitlyUnknown.test(value));
    const previous = stated.get(key);
    const conflict = previous !== undefined && previous !== value;
    if (conflict) warn(`Line ${citation.line} gives conflicting ${label} details. Confirm the value during review.`);
    if (!known || conflict || value.length > limit || (key === 'dueDate' && !calendarDate(value))) {
      if (value.length > limit) warn(`Line ${citation.line} exceeds the ${label} length limit.`);
      if (known && key === 'dueDate' && !calendarDate(value)) warn(`Line ${citation.line} has a due date without a valid YYYY-MM-DD value.`);
      if (active.kind === 'decision') active.row.rationale = unknown();
      else if (key !== 'rationale') active.row[key] = unknown();
      stated.set(key, conflict ? '' : value);
      return;
    }

    const field = {value, citation};
    if (active.kind === 'decision') active.row.rationale = field;
    else if (key !== 'rationale') active.row[key] = field;
    stated.set(key, value);
  }

  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line === marker) fence = undefined;
      active = undefined;
      continue;
    }
    if (fence) continue;
    if (!line) {
      active = undefined;
      continue;
    }

    const heading = line.replace(/^#{1,6}\s+/, '').replace(/:\s*$/, '').toLowerCase();
    if (/^(?:decision|decisions|action item|action items|actions)$/.test(heading)) {
      section = heading.startsWith('decision') ? 'decision' : 'action';
      active = undefined;
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      section = undefined;
      active = undefined;
      continue;
    }

    const bullet = /^[-*+•]\s+|^\d+[.)]\s+/.exec(line);
    const content = bullet ? line.slice(bullet[0].length).replace(/^\[[ xX]\]\s+/, '') : line;
    const tagged = /^(decision|action(?: item)?|rationale|owner|due(?: date)?|deadline)\s*:\s*(.*)$/i.exec(content);
    const label = tagged?.[1].toLowerCase();
    const value = (tagged?.[2] ?? content).trim();
    const citation = {line: index + 1, excerpt: line.slice(0, 300)};
    if (label && label !== 'decision' && !label.startsWith('action')) {
      setMetadata(label, value, citation);
      continue;
    }

    const kind = label ? (label === 'decision' ? 'decision' : 'action') : bullet ? section : undefined;
    if (!kind) {
      active = undefined;
      continue;
    }
    if (draft.actions.length + draft.decisions.length >= MAX_DRAFTS) {
      draft.truncated = true;
      draft.warnings.push('Only the first 24 draft entries are shown.');
      break;
    }

    const parts = value.split(kind === 'action'
      ? /\s*\|\s*(?=(?:owner|due(?: date)?|deadline)\s*:)/i
      : /\s*\|\s*(?=rationale\s*:)/i);
    const statement = parts.shift()?.trim() ?? '';
    active = undefined;
    stated.clear();
    if (!statement || explicitlyUnknown.test(statement)) continue;
    if (statement.length > 160) {
      warn(`Line ${citation.line} exceeds the 160-character draft title limit.`);
      continue;
    }

    const field = {value: statement, citation};
    if (kind === 'decision') {
      const row = {statement: field, rationale: unknown()};
      draft.decisions.push(row);
      active = {kind, row};
    } else {
      const row = {summary: field, owner: unknown(), dueDate: unknown()};
      draft.actions.push(row);
      active = {kind, row};
    }
    for (const part of parts) {
      const colon = part.indexOf(':');
      setMetadata(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim(), citation);
    }
  }

  if (!draft.decisions.length && !draft.actions.length) {
    draft.warnings.push('Add lines beginning with Decision: or Action: to identify draft entries.');
  }
  return draft;
}
