import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_ROLES, DEMO_TRIES } from '../src/shared/demo-tries.ts';
import { demoFiles } from '../src/system/demo-files.ts';
import { makeT } from '../src/shared/i18n/t.ts';

// Every try points at a file of its language's demo and at a recipe of the Kit, and fills
// what the recipe requires; its texts exist in both languages.

const KIT = fileURLToPath(new URL('../src/kit/recipes/', import.meta.url));
interface Schema { properties: Record<string, { oneOf?: { const: string }[] }>; required: string[] }

for (const lang of ['es', 'en'] as const) {
  test(`«Prueba esto» in ${lang}: files of the demo, recipes of the Kit, required fields filled, texts there`, async () => {
    const files = await demoFiles(lang);
    const tr = makeT(lang);
    const key = (k: string) => { const v = tr(k as Parameters<typeof tr>[0]); assert.notEqual(v, k, `${lang}: ${k}`); return v; };
    key('projects.demo.tries.title');
    for (const x of DEMO_TRIES) {
      key(`projects.demo.tries.${x.id}.title`);
      key(`projects.demo.tries.${x.id}.line`);
      for (const role of x.roles) {
        const r = DEMO_ROLES[role];
        const found = r.names.find((n) => (r.folder ? files.some((f) => f.startsWith(`${n}/`)) : files.includes(n)));
        assert.ok(found, `${lang}: ${x.id} finds its ${role}`);
        assert.equal(found, r.names[lang === 'es' ? 0 : 1], `${lang}: the demo of ${lang} has the ${lang} name`);
      }
      if (!x.recipe) {
        const prompt = key(`projects.demo.tries.${x.id}.prompt`);
        x.roles.forEach((_, i) => assert.match(prompt, new RegExp(`\\{file${i + 1}\\}`), `${lang}: ${x.id} names its file ${i + 1}`));
        continue;
      }
      const schema = JSON.parse(await readFile(join(KIT, lang, x.recipe.name, 'inputs.schema.json'), 'utf8')) as Schema;
      const given = new Set([...(x.recipe.field ? [x.recipe.field] : []), ...Object.keys(x.recipe.texts ?? {}), ...Object.keys(x.recipe.values ?? {})]);
      for (const f of given) assert.ok(schema.properties[f], `${lang}: ${x.recipe.name} has the field ${f}`);
      for (const f of schema.required) assert.ok(given.has(f), `${lang}: ${x.id} fills the required ${f}`);
      for (const [f, v] of Object.entries(x.recipe.values ?? {})) {
        const list = schema.properties[f]?.oneOf;
        if (list) assert.ok(list.some((o) => o.const === v), `${lang}: ${f}=${v} is one of its list`);
      }
      for (const k of Object.values(x.recipe.texts ?? {})) key(k);
      if (x.recipe.indications) key(x.recipe.indications);
    }
  });
}
