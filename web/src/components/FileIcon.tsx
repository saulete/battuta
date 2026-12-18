import { FILE_TYPE_ICON, fileTypeOf } from '../../../src/shared/file-types.ts';
import { isPagePath } from '../../../src/shared/pages/types.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { isOn } from '../modules.ts';

/**
 * A file's icon by its type (src/shared/file-types.ts), the one piece for Entregables, its lists and
 * the Ficheros tree: a document, a spreadsheet, a presentation, a picture, a video, a sound, a
 * compressed file, code, a page of Battuta's (`.page.json`, its chart), or a plain page. `image`: a row already known to be a picture (a screenshot
 * kept with no extension); `folder`: a folder. Decorative: the name beside it says what it is.
 */
export function FileIcon({ name, image, folder, size = 14, class: cls }: { name: string; image?: boolean; folder?: boolean; size?: number; class?: string }) {
  const icon = folder ? 'folder' : image ? 'image' : isPagePath(name) && isOn('pages') ? 'usage' : FILE_TYPE_ICON[fileTypeOf(name)];
  return <DesignIcon name={icon} size={size} {...(cls ? { class: cls } : {})} />;
}
