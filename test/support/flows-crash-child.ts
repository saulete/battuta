import { writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { StoreOp } from '../../src/core/data-store.ts';
import type { PythonRunner } from '../../src/core/flows/index.ts';
import { fakePython } from './flows.ts';
import { ROUTINE, flowsOn, openStore, routineAt, stateScripts, watched, type StoreAddress } from './flows-state.ts';

/**
 * A Battuta that dies: runs (or answers) over a store and SIGKILLs itself at one point, the way a
 * crash or a pulled plug would, with nothing flushed or closed. The test then opens the same store
 * in its own process and starts again.
 *
 * argv: address (JSON), project, what (`run` or `answer:<card>:<salida>`), kill point:
 *   before-attempt:<case>:<step>   before the batch that marks the attempt running
 *   script:<case>:<step>           inside the python step, after the attempt was marked
 *   before-close:<case>:<step>     after the step ran, before the batch that saves what it left
 *   before-card:<case>             before the batch that writes the card and the case waiting
 *   after-card:<case>              right after that batch went in
 *   after-run-step                 right after the batch that saves what the run step left, before the run closes
 *   before-answer / after-answer   around the batch of the answer
 *   none                           runs to the end
 */
const [address, project, what, kill] = process.argv.slice(2) as [string, string, string, string];
// It says where it dies first (written at once, never buffered): Windows has no signals, and a
// process killed outright there ends with code 1, as one that failed would.
const die = (): never => { writeSync(2, `crash-child: killed itself at ${kill}\n`); process.kill(process.pid, 'SIGKILL'); throw new Error('unreachable'); };
const [point, caseName, step] = kill.split(':');
const caseKey = caseName ? createHash('sha256').update(await readFile(join(project, 'entrada', caseName))).digest('hex') : '';

const insertsInto = (ops: StoreOp[], space: string) => ops.flatMap((o) => (o.op === 'insert' && o.space === space ? o.records : []));
const isAttemptStart = (ops: StoreOp[]) => insertsInto(ops, 'flow.steps').some((r) => r.data.caseKey === caseKey && r.data.step === step && r.data.status === 'running');
const isAttemptEnd = (ops: StoreOp[]) => ops.some((o) => o.op === 'update' && o.space === 'flow.steps' && o.data.status === 'ok') && ops.some((o) => o.op === 'update' && o.space === 'flow.cases') && closing === true;
const isCard = (ops: StoreOp[]) => insertsInto(ops, 'flow.cards').some((r) => r.data.caseKey === caseKey);
const isAnswer = (ops: StoreOp[]) => insertsInto(ops, 'flow.decisions').length > 0;
const isRunStepEnd = (ops: StoreOp[]) => ops.some((o) => o.op === 'update' && o.space === 'flow.runs' && typeof o.data.progress === 'string');

let closing = false;
const { store, close } = openStore(JSON.parse(address) as StoreAddress, (inner) => watched(inner, {
  before: (ops) => {
    if (point === 'before-attempt' && isAttemptStart(ops)) die();
    if (point === 'before-close' && isAttemptEnd(ops)) die();
    if (point === 'before-card' && isCard(ops)) die();
    if (point === 'before-answer' && isAnswer(ops)) die();
  },
  after: (ops) => {
    if (point === 'after-card' && isCard(ops)) die();
    if (point === 'after-run-step' && isRunStepEnd(ops)) die();
    if (point === 'after-answer' && isAnswer(ops)) die();
  },
}));

const plain = fakePython(stateScripts);
const python: PythonRunner = async (req) => {
  const here = req.input.entrada.caso as { clave?: string } | undefined;
  const mine = here?.clave === caseKey && req.step.id === step;
  if (point === 'script' && mine) die();
  const out = await plain(req);
  closing = mine;
  return out;
};

const { runner, cards } = flowsOn(store, { python });
if (what === 'run') {
  await runner.start(routineAt(project), { version: process.env.FLOW_VERSION!, trigger: 'test' });
} else {
  const [, card, salida] = what.split(':') as [string, string, string];
  await cards.answer(card, { salida });
}
await close();
process.stdout.write(`ended ${ROUTINE}\n`);
