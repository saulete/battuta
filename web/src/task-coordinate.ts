import type { TaskCoordinateView } from '../../src/shared/tasks.ts';
import { post } from './api.ts';

/**
 * «Coordinar» a main task: the server opens one coordinator session with its team on, in the
 * task's project, and answers the same one while it is open.
 */
export const coordinateTask = (id: string) =>
  post<TaskCoordinateView>(`/api/tasks/${encodeURIComponent(id)}/coordinate`, {});
