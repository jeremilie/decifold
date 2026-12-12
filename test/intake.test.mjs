import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

async function loadConfluence() {
  const sdk = `
    export class NeedsAuthenticationError extends Error {}
    export const route = (parts, id) => parts[0] + id + parts[1];
    export default {asUser: (...args) => {
      if (args.length !== 0) throw new Error('Expected current caller');
      return {requestConfluence: (...params) => globalThis.syntheticConfluence(...params)};
    }};`;
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === '@forge/api') {
      return {url: `data:text/javascript,${encodeURIComponent(sdk)}`, shortCircuit: true};
    }
    return nextResolve(specifier, context);
  } });
  try {
    return await import('../src/confluence.ts');
  } finally {
    hook.deregister();
  }
}

test('structured notes produce cited drafts and retain explicitly unknown values', async () => {
  const {draftMeetingNotes} = await import('../src/intake.ts');
  const source = {kind: 'confluence', pageId: '123'};
  const draft = draftMeetingNotes([
    '# Decisions',
    '- Keep the current release window',
    '  Rationale: Permit staged verification',
    '# Action items',
    '- Action: Update the handoff checklist | owner: Maya Singh | due: 2027-01-25',
    '- Action: Confirm availability',
    '  Owner: TBD',
    '  Due: Next Friday',
    '# Discussion',
    '- A participant mentioned approval.',
  ].join('\r\n'), source);

  assert.equal(draft.method, 'rules');
  assert.deepEqual(draft.source, source);
  assert.deepEqual(draft.decisions, [{
    statement: {value: 'Keep the current release window', citation: {line: 2, excerpt: '- Keep the current release window'}},
    rationale: {value: 'Permit staged verification', citation: {line: 3, excerpt: 'Rationale: Permit staged verification'}},
  }]);
  assert.equal(draft.actions.length, 2);
  assert.equal(draft.actions[0].owner.value, 'Maya Singh');
  assert.equal(draft.actions[0].dueDate.value, '2027-01-25');
  assert.equal(draft.actions[0].owner.citation.line, 5);
  assert.deepEqual(draft.actions[1].owner, {value: null, citation: null});
  assert.deepEqual(draft.actions[1].dueDate, {value: null, citation: null});
  assert.equal(draft.truncated, false);
  assert.equal(draft.warnings.length, 1);
});

test('only complete evidence is used when source limits are reached', async () => {
  const {draftMeetingNotes} = await import('../src/intake.ts');
  const draft = draftMeetingNotes(`Decision: Leave the schedule in place\nAction: ${'x'.repeat(25000)}`);
  assert.equal(draft.truncated, true);
  assert.equal(draft.decisions.length, 1);
  assert.deepEqual(draft.actions, []);
  assert.ok(draft.warnings.length);
  assert.throws(() => draftMeetingNotes({notes: 'unexpected object'}), /meeting notes/i);
});

const paragraph = (...texts) => ({type: 'paragraph', content: texts.map(text => ({type: 'text', text}))});
const page = (content, title = 'Planning notes') => ({
  id: '123', status: 'current', title,
  version: {number: 1},
  body: {atlas_doc_format: {representation: 'atlas_doc_format', value: JSON.stringify({type: 'doc', version: 1, content})}},
});

test('Confluence reads one caller-authorized page and extracts plain text only', async t => {
  const {readConfluencePage} = await loadConfluence();
  t.after(() => delete globalThis.syntheticConfluence);
  const calls = [];
  globalThis.syntheticConfluence = async (url, options) => {
    calls.push([url, options.method]);
    return Response.json(page([
      {type: 'heading', attrs: {level: 2}, content: [{type: 'text', text: 'Decisions'}]},
      paragraph('Decision: Keep ', 'the release window'),
      {type: 'extension', attrs: {parameters: {restricted: 'macro parameter'}}, content: [paragraph('macro text')]},
      paragraph('Rationale: Permit verification'),
    ]));
  };
  assert.deepEqual(await readConfluencePage('123'), {
    id: '123', title: 'Planning notes', text: '## Decisions\nDecision: Keep the release window\nRationale: Permit verification', truncated: false, version: 1,
  });
  assert.deepEqual(calls, [['/wiki/api/v2/pages/123?body-format=atlas_doc_format', 'GET']]);
  await assert.rejects(readConfluencePage('not-a-page-id'), /numeric Confluence page ID/i);
  assert.equal(calls.length, 1);
});

test('Confluence protects unavailable page details and drops incomplete oversized lines', async t => {
  const {readConfluencePage} = await loadConfluence();
  t.after(() => delete globalThis.syntheticConfluence);
  for (const status of [403, 404]) {
    globalThis.syntheticConfluence = async () => new Response('private page title', {status});
    await assert.rejects(readConfluencePage('123'), {message: 'Confluence page unavailable to your account.'});
  }
  globalThis.syntheticConfluence = async () => Response.json(page([paragraph('Decision: Use the agreed scope'), paragraph('Action: ' + 'x'.repeat(25000))]));
  const result = await readConfluencePage('123');
  assert.equal(result.text, 'Decision: Use the agreed scope');
  assert.equal(result.truncated, true);
});
