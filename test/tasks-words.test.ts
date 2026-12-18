import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** A task's stage is its «Estado» everywhere: the column, the filter, the task page's history and a proposed change. */
for (const [lang, word] of [['es', 'Estado'], ['en', 'Status']] as const) {
  test(`the stage reads «${word}» on the task page too (${lang})`, () => {
    const tasks = (JSON.parse(readFileSync(`src/shared/i18n/messages/${lang}/tasks.json`, 'utf8')) as { tasks: Record<string, Record<string, unknown>> }).tasks;
    const proposal = tasks.proposal as { field: Record<string, string> };
    assert.deepEqual([tasks.stageColumn, tasks.event!.stage, proposal.field.stage], [word, word, word]);
  });
}
