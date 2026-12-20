/**
 * A notice for the person (spec 6): a permission's wait, an outside session that asks, a routine's run
 * that failed. With a tab listening, the page shows it (and keeps quiet for what is in front); with
 * none, the operating system does, if the person turned notifications on and, under an engine, only
 * where it allows native notices. One door, so every notice follows the same preferences.
 */
export interface PersonNoticeDeps {
  hub: { readonly subscribers: number; publish: (type: string, data: unknown) => void };
  settings: { notifications?: string | undefined };
  opts: { engine?: unknown; nativeNotifications?: boolean | undefined };
  notifyPerson: (title: string, body: string) => void;
}

export function personNotice(d: PersonNoticeDeps): <N extends { title: string; body: string }>(n: N) => void {
  return (n) => {
    if (d.hub.subscribers > 0) d.hub.publish('notify', n);
    else if (d.settings.notifications === 'on' && (!d.opts.engine || d.opts.nativeNotifications)) d.notifyPerson(n.title, n.body);
  };
}
