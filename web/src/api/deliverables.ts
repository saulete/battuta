import type { CopyBundle, DeliverableAction, DeliverableBefore, DeliverableTarget, DeliverablesView, LinkedAnswer, OtherInstancesView, ShownCopy } from '../../../src/shared/api.ts';
import { post, request } from './http.ts';

export const deliverablesApi = {
  /** Entregables (spec 6). */
  async deliverables(query = '', signal?: AbortSignal): Promise<DeliverablesView> { return (await request(`/api/deliverables${query}`, signal ? { signal } : {})).json(); },
  /** The copy kept of the version a chat card shows; null: none, and the card reads the original. */
  async shownDeliverable(q: { sessionId: string; path: string; id?: string; size?: number }): Promise<{ copy: ShownCopy | null; inTrash?: true }> {
    const p = new URLSearchParams({ sessionId: q.sessionId, path: q.path });
    if (q.id) p.set('id', q.id);
    if (q.size !== undefined) p.set('size', String(q.size));
    return (await request(`/api/deliverables/shown?${p}`)).json();
  },
  /** What a document's copy carries (spec 6): its pieces kept, and those it could not keep, with why; null: none. */
  async deliverableBundle(id: string): Promise<{ bundle: CopyBundle | null }> {
    return (await request(`/api/deliverables/bundle?${new URLSearchParams({ id })}`)).json();
  },
  /** One piece of a copy (a picture, a page's style sheet), by the path its document writes. */
  async deliverableAsset(id: string, src: string, signal?: AbortSignal): Promise<Blob> {
    return (await request(`/api/deliverables/asset?${new URLSearchParams({ id, src })}`, signal ? { signal } : {})).blob();
  },
  /** A file an answer named (spec 6, «Enlaces del chat»): where it was, whether it is there, and the copy kept of it. */
  async linkedFile(q: { sessionId: string; msg: string; ref: string }): Promise<LinkedAnswer> {
    return (await request(`/api/deliverables/linked?${new URLSearchParams(q)}`)).json();
  },
  changeDeliverable: (id: string, what: string) => post<{ sessionId: string; queued: boolean; created: boolean }>('/api/deliverables/change', { id, what }),
  /** «Mostrar en el Finder / Explorador»: only on Battuta's own machine (spec 6). */
  revealDeliverable: (id: string) => post('/api/deliverables/reveal', { id }),
  /** «Actualizar»: the original copied again as a new version, or «ya estaba al día». */
  refreshDeliverable: (id: string) => post<{ kept: 'saved' | 'same' | 'secret' | 'too-big'; id: string }>('/api/deliverables/refresh', { id }),
  /** A page opened: its sources read again when they changed or are old, kept as a new version (spec 6, «Páginas»); `force`: «Poner al día ahora». */
  refreshPage: (id: string, force = false) => post<{ state: 'fresh' | 'refreshed' | 'source-gone' | 'page-gone' | 'page-changed'; problems?: Record<string, { error: string }> }>('/api/deliverables/page-refresh', { id, ...(force ? { force } : {}) }),
  /** A key typed on a page source's card: kept in the secret store for that origin only, never returned. */
  keepSourceSecret: (b: { name: string; origin: string; value: string }) => post('/api/pages/source-secret', b),
  /** «Recuperar»: a document out of «Superados». */
  recoverDeliverable: (id: string) => post('/api/deliverables/recover', { id }),
  /** «Separar»: a family by name parted; the paths it changed, for «Deshacer». */
  separateDeliverables: (paths: string[]) => post<{ paths: string[] }>('/api/deliverables/separate', { paths }),
  /** «Deshacer» of «Separar». */
  joinDeliverables: (paths: string[]) => post<{ joined: number }>('/api/deliverables/join', { paths }),
  /**
   * «Descartar» in Te toca: every copy of that content to the trash; «Borrar» in Entregables (`whole`):
   * the document with every version. `trashIds` brings them all back.
   */
  removeDeliverable: (id: string, whole = false) => post<{ trashId: string | null; trashIds?: string[] }>('/api/deliverables/remove', whole ? { id, whole } : { id }),
  /** A move on where rows stand: what each was comes back, for Deshacer. */
  deliverableState: (target: DeliverableTarget, action: DeliverableAction) => post<{ before: DeliverableBefore[] }>('/api/deliverables/state', { ...target, action }),
  restoreDeliverableStates: (items: DeliverableBefore[]) => post('/api/deliverables/state/restore', { items }),
  /** What the kept copies take on disk, for Estado. */
  async deliverablesUsage(): Promise<{ bytes: number; complete: boolean }> { return (await request('/api/deliverables/usage')).json(); },
  /** Estado: other Battutas running on this computer. */
  async otherInstances(): Promise<OtherInstancesView> { return (await request('/api/other-instances')).json(); },
};
