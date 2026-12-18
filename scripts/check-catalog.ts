/**
 * `node scripts/check-catalog.ts`: tries every remote of the connector catalogue against the real
 * service, with the same discovery Battuta uses (`detectAccess`: an `initialize` without a credential,
 * the 401, its resource metadata, its authorization server), and says whether each one still answers
 * as its entry says (an account, a key, or nothing). It uses the network, so it is not part of the
 * tests or the check: run it by hand before changing an entry or its `tested` date. It signs in to
 * nothing and registers nothing. Exits 1 when one does not match.
 */
import { CATALOG, expectedAccess } from '../src/mcp/catalog.ts';
import { detectAccess, tryRegistration } from '../src/mcp/oauth.ts';
import { safeNet } from '../src/system/safe-net/index.ts';
import { isMain } from './test.ts';

export async function checkCatalog(log: (line: string) => void = console.log): Promise<boolean> {
  let ok = true;
  const net = safeNet();
  try {
    for (const entry of CATALOG) {
      const want = expectedAccess(entry);
      if (!want || entry.start.kind !== 'remote') continue;
      const found = await detectAccess(entry.start.url, { fetch: net.fetch, timeoutMs: 15_000 });
      let same = found.kind === want;
      const where = found.kind === 'oauth' ? ` (authorization at ${found.discovery.authorizationServerUrl})` : found.kind === 'unknown' && found.status ? ` (HTTP ${found.status})` : '';
      // Found is not enough for an account: its registration must accept Battuta as a client.
      let registers = '';
      if (found.kind === 'oauth') {
        const r = await tryRegistration(found.discovery, { fetch: net.fetch, redirectUrl: 'http://127.0.0.1:4317/api/connectors/callback', timeoutMs: 15_000 });
        registers = r.ok ? ', registers' : `, its registration refuses Battuta${r.status ? ` (HTTP ${r.status})` : ''}`;
        if (!r.ok) same = false;
      }
      if (!same) ok = false;
      log(`${same ? 'ok  ' : 'FAIL'} ${entry.id.padEnd(14)} ${entry.start.url}: ${found.kind}${where}${registers}${found.kind === want ? '' : `, the entry says ${want}`}`);
    }
  } finally { await net.close(); }
  return ok;
}

if (isMain(process.argv[1], import.meta.url)) {
  const ok = await checkCatalog();
  console.log(ok ? 'check-catalog: every remote answers as its entry says.' : 'check-catalog: some remote does not answer as its entry says.');
  process.exitCode = ok ? 0 : 1;
}
