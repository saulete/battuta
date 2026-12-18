import { signal } from '@preact/signals';
import { api } from './api.ts';
import { saveAs } from './panels/FileViews.tsx';
import type { BackupView, RestoreView } from '../../src/shared/api.ts';

/** Copia de seguridad: the state as the server last said (events: `backup`). */
export const backupView = signal<BackupView | null>(null);

/** Restaurar: the state as the server last said (events: `restore`). */
export const restoreView = signal<RestoreView | null>(null);

type SaveTarget = { createWritable(): Promise<WritableStream> };
type WithSavePicker = { showSaveFilePicker?: (o: { suggestedName: string }) => Promise<SaveTarget> };

/**
 * «Descargar copia», with the person's session: saved as it arrives where the browser can (a file
 * picked on disk), so a big copy is never held whole in the page; elsewhere, as a file in one piece.
 */
export async function downloadCopy(name: string): Promise<void> {
  await saveResponse(await api.backup.download(name), name);
}

/**
 * A download as it arrives: to a file the person picks where the browser can, so it is never held
 * whole in the page; elsewhere, as one file. False when the person closed the picker.
 */
export async function saveResponse(res: Response, name: string): Promise<boolean> {
  const picker = (window as unknown as WithSavePicker).showSaveFilePicker;
  if (picker && res.body) {
    let target: SaveTarget;
    try { target = await picker({ suggestedName: name }); } catch { await res.body.cancel(); return false; }
    await res.body.pipeTo(await target.createWritable());
    return true;
  }
  saveAs(await res.blob(), name);
  return true;
}
