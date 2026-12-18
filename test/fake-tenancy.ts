import { join } from 'node:path';
import type { AuditEvent, LaunchSpec, Principal, Tenancy } from '../src/core/tenancy.ts';

export interface FakeTenancy extends Tenancy {
  people: Principal[];
  setCurrent(p: Principal): void;
  launches: { principal: string; spec: LaunchSpec }[];
  events: AuditEvent[];
}

/** Three invented people: the socket's test double. */
export function fakeTenancy(home: string): FakeTenancy {
  const people: Principal[] = [
    { id: 'p1', name: 'Ana' },
    { id: 'p2', name: 'Luis' },
    { id: 'p3', name: 'Marta' },
  ];
  let current = people[0]!;
  const launches: { principal: string; spec: LaunchSpec }[] = [];
  const events: AuditEvent[] = [];
  const known = (p: Principal): Principal => {
    const found = people.find((x) => x.id === p.id);
    if (!found) throw new Error('tenancy: unknown principal');
    return found;
  };
  return {
    people,
    setCurrent: (p) => { current = known(p); },
    launches,
    events,
    identity: { current: () => current },
    data: { forPrincipal: (p) => join(home, 'people', known(p).id) },
    launcher: {
      launch: async (p, spec) => {
        known(p);
        launches.push({ principal: p.id, spec });
        return { code: 0 };
      },
    },
    audit: { record: (e) => { events.push(e); } },
  };
}
