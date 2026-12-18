import { appendFileSync, existsSync } from 'node:fs';
import { AssistantSlots } from '../../src/core/assistant-slots.ts';
import { SlotRegistry } from '../../src/system/slot-registry.ts';
import { ProcessIdentity } from '../../src/system/process-identity.ts';

/**
 * One Battuta process asking for a place in the shared register (stage 3 test): it logs «wait»
 * once it is in the queue (its arrival, written before it waits), «in» when it gets it and «out» when
 * it lets it go, holding it `holdMs` (or for ever with -1, to be killed; or, with «gate», until the
 * file `<log>.go` exists: the test opens it once what it checks has happened).
 */
const [dir, owner, perPerson, total, holdMs, log, name] = process.argv.slice(2);
const slots = new AssistantSlots({ perPerson: Number(perPerson), total: Number(total), store: new SlotRegistry({ dir: dir!, identity: new ProcessIdentity() }), pollMs: 50, settleMs: 120 });
let waiting = false;
const slot = await slots.acquire(owner!, () => { if (!waiting) { waiting = true; appendFileSync(log!, `wait ${name} ${Date.now()}\n`); } });
appendFileSync(log!, `in ${name} ${Date.now()}\n`);
// Held for ever (until killed): a timer keeps the process alive.
if (Number(holdMs) < 0) { setInterval(() => {}, 1000); await new Promise(() => {}); }
if (holdMs === 'gate') while (!existsSync(`${log}.go`)) await new Promise((r) => setTimeout(r, 20));
else await new Promise((r) => setTimeout(r, Number(holdMs)));
appendFileSync(log!, `out ${name} ${Date.now()}\n`);
slot.release();
await new Promise((r) => setTimeout(r, 50));
process.exit(0);
