import type { VNode } from 'preact';
import { t } from '../store.ts';
import './tech-detail.css';

/**
 * An error's technical detail, folded under its plain sentence: the file or the variable that
 * whoever administers Battuta needs, a connector's answer, a flow step's output. On a desktop that
 * is the same person, so the fold is enough; Estado › Detalles técnicos keeps the same detail where
 * it has a line. A long one scrolls inside, and the keyboard reaches it to scroll.
 */
export function TechDetail({ text }: { text: string }): VNode {
  return (
    <details class="tech-detail">
      <summary>{t.value('common.techDetail')}</summary>
      <pre class="tech-detail-text" tabIndex={0}>{text}</pre>
    </details>
  );
}
