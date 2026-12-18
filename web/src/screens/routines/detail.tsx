import { projectName } from '../../sessions.ts';
import type { Entry } from '../../routines.ts';
import { LocalDetail } from './local-detail.tsx';
import { CloudDetail } from './cloud-detail.tsx';
import { ScheduledDetail } from './scheduled-detail.tsx';
import { SessionCronDetail } from './session-cron-detail.tsx';

export function Detail({ e }: { e: Entry }) {
  if (e.cls === 'local') return <LocalDetail key={e.routine.id} r={e.routine} />;
  if (e.cls === 'cloud') return <CloudDetail key={e.cloud.id} c={e.cloud} />;
  if (e.cls === 'scheduled') return <ScheduledDetail key={e.scheduled.id} s={e.scheduled} sessionName={e.session?.name ?? e.scheduled.sessionId.slice(0, 8)} project={e.session ? projectName(e.session.projectPath) : undefined} />;
  return <SessionCronDetail key={e.key} e={e} />;
}
