import type { PageKey } from './i18n.ts';
import type { ViewCtx } from './problems.tsx';

/**
 * `@battuta/app-kit/page`: the only door of the box (the page engine) an installed app's template
 * views import (docs/spec.md, «Aplicaciones»); the build points that name here (scripts/web-build.ts),
 * in the box and in the page, where an app may draw its pages live. Only what the box itself draws
 * with: no state, no requests. Every name it exports is part of the contract: adding one is allowed,
 * changing or removing one needs a new contract version (test/web-app-registry.test.ts keeps the list).
 */
export type { PageLive, ViewCtx } from './problems.tsx';
export type { PageRecipe, PageWarning } from '../../../src/shared/pages/types.ts';
export type { IconName } from '../design/Icon.tsx';
export { Problems } from './problems.tsx';
export { warningsAt } from '../../../src/shared/pages/validate.ts';
export { DesignIcon } from '../design/Icon.tsx';
export {
  BannerBar, BarTable, ChartFrame, ChartGrid, ColumnChart, ColumnSearch, EmptyNotice, Indicator, IndicatorRow, LineChart, NetworkChart, PageTabs, PeriodChart,
  SegmentedControl, StatusBadge, TimelineChart, networkTable, nthColor, periodTable, timelineTable, type ChartSeries, type PeriodSelection,
} from '../design/primitives.tsx';

/** One of the app's own words for its pages (`<id>.pages.*` in its messages), in the reader's language. */
export const pageText = (ctx: Pick<ViewCtx, 'tr'>, key: string, vars?: Record<string, string | number>): string => ctx.tr(key as PageKey, vars);
