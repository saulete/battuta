import type { TaskView } from '../../src/shared/tasks.ts';
import { post } from './api.ts';

/**
 * «Convertir esta sesión en tarea»: the task links the session and takes its project and agent.
 * It lives outside api.ts so that file does not grow with every small task door.
 */
export const taskFromSession = (o: { sessionId: string; text: string; brief?: string | null; criteria?: string | null }) =>
  post<TaskView>('/api/tasks/from-session', o);
