import api, { NeedsAuthenticationError, route } from '@forge/api';
import { DomainError } from './domain';
import { MAX_INTAKE_CHARS } from './intake';

const MAX_RESPONSE_CHARS = 1_000_000;
const MAX_DOCUMENT_NODES = 10_000;
const MAX_DOCUMENT_DEPTH = 48;
const PAGE_UNAVAILABLE = 'Confluence page unavailable to your account.';
const PAGE_TOO_LARGE = 'This Confluence page is too large to preview. Paste the relevant notes instead.';
const PAGE_UNREADABLE = 'The Confluence page could not be read as meeting notes.';

type ObjectRecord = Record<string, unknown>;
type PagePreview = {id: string; title: string; version: number | null; text: string; truncated: boolean};

const object = (value: unknown): ObjectRecord | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as ObjectRecord : undefined;

const containers = new Set([
  'doc', 'paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem',
  'table', 'tableRow', 'tableCell', 'tableHeader', 'panel', 'expand', 'nestedExpand',
  'layoutSection', 'layoutColumn', 'taskList', 'taskItem', 'decisionList', 'decisionItem',
]);
const lineBlocks = new Set(['paragraph', 'heading', 'listItem', 'taskItem', 'decisionItem']);

function plainText(document: ObjectRecord) {
  let text = '';
  let nodes = 0;
  let truncated = false;

  function append(value: string) {
    if (text.length + value.length > MAX_INTAKE_CHARS) {
      truncated = true;
      return;
    }
    text += value;
  }

  function visit(value: unknown, depth: number) {
    if (++nodes > MAX_DOCUMENT_NODES || depth > MAX_DOCUMENT_DEPTH) truncated = true;
    if (truncated) return;
    const node = object(value);
    const type = node?.type;
    if (typeof type !== 'string') return;
    if (type === 'text' && typeof node?.text === 'string') {
      append(node.text);
      return;
    }
    if (type === 'hardBreak') {
      append('\n');
      return;
    }
    if (!containers.has(type) || !Array.isArray(node?.content)) return;

    if (type === 'heading') append('## ');
    if (type === 'listItem') append('- ');
    if (type === 'taskItem') append('Action: ');
    if (type === 'decisionItem') append('Decision: ');
    for (const child of node.content) {
      visit(child, depth + 1);
      if (truncated) return;
    }
    if (lineBlocks.has(type) && !text.endsWith('\n')) append('\n');
  }

  visit(document, 0);
  if (truncated) text = text.slice(0, text.lastIndexOf('\n') + 1);
  return {text: text.trim(), truncated};
}

export async function readConfluencePage(pageId: unknown): Promise<PagePreview> {
  if (typeof pageId !== 'string' || !/^[1-9]\d{0,18}$/.test(pageId.trim())) {
    throw new DomainError('Enter a numeric Confluence page ID.');
  }
  const id = pageId.trim();
  try {
    const response = await api.asUser().requestConfluence(
      route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`,
      {method: 'GET', headers: {Accept: 'application/json'}, redirect: 'error'},
    );
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        throw new DomainError('Confluence page preview is temporarily unavailable. Try again later.');
      }
      throw new DomainError(PAGE_UNAVAILABLE);
    }
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_CHARS) throw new DomainError(PAGE_TOO_LARGE);
    const encoded = await response.text();
    if (encoded.length > MAX_RESPONSE_CHARS) throw new DomainError(PAGE_TOO_LARGE);

    const page = object(JSON.parse(encoded));
    if (page?.id !== id || typeof page.title !== 'string') throw new DomainError(PAGE_UNREADABLE);
    const adf = object(object(page.body)?.atlas_doc_format);
    if (typeof adf?.value !== 'string') throw new DomainError(PAGE_UNREADABLE);
    const document = object(JSON.parse(adf.value));
    if (document?.type !== 'doc' || !Array.isArray(document.content)) throw new DomainError(PAGE_UNREADABLE);
    const preview = plainText(document);
    if (!preview.text) throw new DomainError(preview.truncated ? PAGE_TOO_LARGE : 'This Confluence page has no readable meeting notes.');
    const recordedVersion = object(page.version)?.number;
    const version = typeof recordedVersion === 'number' && Number.isSafeInteger(recordedVersion) && recordedVersion > 0
      ? recordedVersion : null;
    return {id, title: page.title.trim().slice(0, 255), version, ...preview};
  } catch (error) {
    if (error instanceof NeedsAuthenticationError || error instanceof DomainError) throw error;
    if (error instanceof SyntaxError) throw new DomainError(PAGE_UNREADABLE);
    throw new DomainError('Confluence preview is unavailable. Check that Confluence is connected for this Jira site.');
  }
}
