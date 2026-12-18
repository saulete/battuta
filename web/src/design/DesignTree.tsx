import type { VNode } from 'preact';
import { t } from '../store.ts';
import { ListRow, Sheet, Tree, TreeItem } from './primitives.tsx';

/**
 * The gallery of the tree with a guide line: two levels of folders, the chosen one marked, so the
 * indentation and the tick are seen with the rows a screen uses.
 */
export function DesignTree(): VNode {
  const tr = t.value;
  return (
    <Sheet title={tr('design.treeTitle')} subtitle={tr('design.treeSub')}>
      <div class="design-tree">
        <Tree label={tr('design.treeLabel')}>
          <TreeItem><ListRow selected title={tr('design.treeInbox')} meta="3" onClick={() => {}} /></TreeItem>
          <TreeItem>
            <ListRow title={tr('design.treeProjects')} onClick={() => {}} />
            <Tree nested>
              <TreeItem><ListRow title={tr('design.treeClients')} meta="2" onClick={() => {}} /></TreeItem>
              <TreeItem>
                <ListRow title={tr('design.treeOld')} onClick={() => {}} />
                <Tree nested>
                  <TreeItem><ListRow title={tr('design.treeArchive')} onClick={() => {}} /></TreeItem>
                </Tree>
              </TreeItem>
            </Tree>
          </TreeItem>
          <TreeItem><ListRow title={tr('design.treeSent')} onClick={() => {}} /></TreeItem>
        </Tree>
      </div>
    </Sheet>
  );
}
