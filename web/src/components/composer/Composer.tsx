import type { VNode } from 'preact';
import { LaunchComposer, type LaunchComposerProps } from './launch.tsx';
import { SessionComposer, type SessionComposerProps } from './session.tsx';

export { ComposerOff } from './ComposerOff.tsx';

export type ComposerProps = ({ mode: 'launch' } & LaunchComposerProps) | ({ mode: 'session' } & SessionComposerProps);

/**
 * The one box to write to an assistant, everywhere: `launch` starts a session (Nueva sesión, a
 * project's page, the Asistente), `session` follows one. Both share the card, the bar, the `/` and
 * `@` menus, the keys and the line under it; each mode brings only what is its own.
 */
export function Composer(props: ComposerProps): VNode {
  if (props.mode === 'session') {
    const { mode: _mode, ...rest } = props;
    return <SessionComposer {...rest} />;
  }
  const { mode: _mode, ...rest } = props;
  return <LaunchComposer {...rest} />;
}
