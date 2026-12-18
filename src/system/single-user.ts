import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import type { LaunchSpec, Principal, Tenancy } from '../core/tenancy.ts';
import { withoutSecrets } from './exec.ts';

/** The one person of a computer: the user Battuta runs as. */
export function localPrincipal(): Principal {
  const u = userInfo();
  return { id: 'local', name: u.username };
}

/**
 * The four answers of one person: the machine's user, its
 * home, a process as them, and no company audit. The multiuser layer replaces all four; nothing
 * else in the core may know which one it is talking to.
 */
export function singleUserTenancy(home: string, env: Record<string, string | undefined> = process.env): Tenancy {
  const who = localPrincipal();
  const only = (p: Principal): void => {
    if (p.id !== who.id) throw new Error('tenancy: this Battuta has one person');
  };
  return {
    identity: { current: () => who },
    data: { forPrincipal: (p) => { only(p); return home; } },
    launcher: {
      launch: async (p, spec: LaunchSpec) => {
        only(p);
        const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(spec.program);
        return await new Promise((resolve) => {
          execFile(spec.program, spec.args, { cwd: spec.cwd, windowsHide: true, shell: isCmd, env: withoutSecrets(spec.env ?? env) }, (err) => {
            const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
            resolve({ code });
          });
        });
      },
    },
    audit: { record: () => {} },
  };
}
