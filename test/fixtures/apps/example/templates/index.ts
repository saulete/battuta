import type { AppPageTemplate, PageObj, TemplateTexts } from '../../../../../src/core/apps/index.ts';

/**
 * The example app's page template (docs/spec.md, «Aplicaciones»): a page of notes, each block one
 * note. Only types come from the core: this module runs on the server, in the page and in the box.
 */

const isObj = (v: unknown): v is PageObj => !!v && typeof v === 'object' && !Array.isArray(v);

export const templates: AppPageTemplate[] = [{
  name: 'example-notes',
  source: null,
  fields: [],
  columns: () => [],
  rules: (c) => ({
    page: () => {},
    block: (b, at) => {
      if (!c.shape(b, at, ['type', 'text'], ['type', 'text'], 'note')) return;
      if (b.type !== 'note') c.warn(`${at}.type`, 'bad-value', { field: 'type', value: String(b.type).slice(0, 24), allowed: 'note' }, 'note');
      if (isObj(b)) c.text(b, 'text', at, 'note');
    },
  }),
}];

export const texts: TemplateTexts = {
  'example-notes': {
    line: '`example-notes`: a page of notes of the example app.',
    guide: 'A recipe of the template `example-notes`: { template: "example-notes", title, tabs: [{ id, title, blocks: [{ type: "note", text }] }] }.',
  },
};
