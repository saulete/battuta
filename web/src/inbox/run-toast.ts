import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { ApiError } from '../api.ts';

/** A failed call of a card in Te toca, said in a toast; null, so a `then` can keep its own shape. */
export const failedToast = (e: unknown) => {
  showToast(
    t.value('files.failed', {
      detail: e instanceof ApiError ? e.message : e instanceof Error ? e.message : '',
    }),
  );
  return null;
};
