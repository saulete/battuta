import { promises as dns } from 'node:dns';
import { domainToASCII } from 'node:url';
import type { MailHostProvider } from '../../shared/mail.ts';

/**
 * Where a domain's mail lives, read from its MX records with the system's own resolver (no third
 * party is asked). Only the exact provider suffixes count: a look-alike name is no provider.
 */
const SUFFIXES: [RegExp, MailHostProvider][] = [
  [/\.mail\.protection\.outlook\.com$/, 'microsoft365'],
  [/\.olc\.protection\.outlook\.com$/, 'outlook'],
  [/(?:^|\.)google\.com$/, 'gmail'],
  [/(?:^|\.)googlemail\.com$/, 'gmail'],
  [/^mx[0-9]*\.zoho\.com$/, 'zoho'],
  [/^mx[0-9]*\.zoho\.eu$/, 'zoho-eu'],
  [/^mx[0-9]*\.zoho(?:cloud)?\.[a-z.]+$/, 'zoho-other'],
  [/(?:^|\.)messagingengine\.com$/, 'fastmail'],
  [/(?:^|\.)mail\.icloud\.com$/, 'icloud'],
  [/(?:^|\.)yahoodns\.net$/, 'yahoo'],
  [/(?:^|\.)gmx\.(?:net|com)$/, 'gmx'],
];

/** The provider of the first MX host (in the order given) that matches one. */
export function providerOfMx(hosts: string[]): MailHostProvider | null {
  for (const raw of hosts) {
    const host = raw.trim().toLowerCase().replace(/\.$/, '');
    for (const [suffix, provider] of SUFFIXES) if (suffix.test(host)) return provider;
  }
  return null;
}

export type ResolveMx = (domain: string) => Promise<{ exchange: string; priority: number }[]>;

/**
 * The provider of an address's domain, by MX priority, or null when it is unknown, the name has no
 * MX or the resolver takes longer than `timeoutMs` (3 s): a guess is never worth a wait.
 */
export async function mailProviderOf(address: string, o: { resolveMx?: ResolveMx; timeoutMs?: number } = {}): Promise<{ provider: MailHostProvider; mx: string } | null> {
  const m = /^[^@\s]+@([^@\s]+)$/.exec(address.trim());
  if (!m) return null;
  const domain = domainToASCII(m[1]!.toLowerCase().replace(/\.$/, ''));
  if (!domain || !domain.includes('.')) return null;
  const resolve = o.resolveMx ?? ((d: string) => dns.resolveMx(d));
  let timer: NodeJS.Timeout | undefined;
  try {
    const records = await Promise.race([
      resolve(domain),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), o.timeoutMs ?? 3_000); timer.unref?.(); }),
    ]);
    const ordered = [...records].sort((a, b) => a.priority - b.priority).map((r) => r.exchange.toLowerCase().replace(/\.$/, ''));
    for (const mx of ordered) {
      const provider = providerOfMx([mx]);
      if (provider) return { provider, mx };
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
