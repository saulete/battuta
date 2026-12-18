// Loaded with --require into the runs of test/repo-init-swap.script.ts: a deterministic swap
// right after one exact mkdir or writeFile (INJECT_ON, INJECT_PATH): SWAP_FROM becomes a link to
// SWAP_TO. With WATCH_INSIDE and WATCH_LOG, every folder made whose real path lands inside
// WATCH_INSIDE is written to WATCH_LOG, so a test sees one made there even if it is removed later.
// Not a test file itself.
'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');

const { INJECT_ON, INJECT_PATH, SWAP_FROM, SWAP_TO, WATCH_INSIDE, WATCH_LOG } = process.env;
const swap = () => { fs.renameSync(SWAP_FROM, `${SWAP_FROM}.moved`); fs.symlinkSync(SWAP_TO, SWAP_FROM); };
const realMkdir = fsp.mkdir;
const realWriteFile = fsp.writeFile;

fsp.mkdir = async function mkdir(p, ...rest) {
  const r = await realMkdir.call(this, p, ...rest);
  if (WATCH_INSIDE && WATCH_LOG) {
    try {
      const real = fs.realpathSync(String(p));
      if (real === WATCH_INSIDE || real.startsWith(`${WATCH_INSIDE}/`)) fs.appendFileSync(WATCH_LOG, `${real}\n`);
    } catch { /* gone already */ }
  }
  if (INJECT_ON === 'mkdir' && String(p) === INJECT_PATH) swap();
  return r;
};
fsp.writeFile = async function writeFile(p, ...rest) {
  const r = await realWriteFile.call(this, p, ...rest);
  if (INJECT_ON === 'writeFile' && String(p) === INJECT_PATH) swap();
  return r;
};
syncBuiltinESMExports();
