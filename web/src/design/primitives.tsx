/**
 * The pieces of the design system, behind one door: each one lives in a file of this folder and is
 * re-exported here, so what imports a piece from `design/primitives.tsx` does not change when a
 * piece moves.
 */
export type { Tone } from './tone.ts';

export { Button, IconButton, AiIcon, type ButtonProps, type IconButtonProps } from './buttons.tsx';

export {
  PopoverMenu,
  type PopoverMenuProps,
  ActionMenu,
  type ActionMenuProps,
  type ActionMenuItem,
  MenuGroup,
  menuRuns,
} from './menus.tsx';

export {
  StatusBadge,
  badgeTone,
  type StatusBadgeProps,
  PillToggle,
  type PillToggleProps,
  PillMenu,
  type PillMenuProps,
  TopbarIndicator,
  type TopbarIndicatorProps,
} from './pills.tsx';

export { TooltipLayer, TIP_DELAY_MS } from './tooltip.tsx';

export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentedOption,
  PageTabs,
  type PageTabsProps,
  type PageTabOption,
  WorkTabs,
  type WorkTabsProps,
  type WorkTabOption,
  ClosableTabs,
  type ClosableTabsProps,
  type ClosableTab,
} from './tabs.tsx';

export { useMedia } from './use-media.ts';

/** A piece's own Esc: it closes only that piece, and not what is behind it. */
export { useEscDismiss } from './dismiss.ts';

export {
  projectInitials,
  ProjectAvatar,
  type ProjectAvatarProps,
  TypeLabel,
  type TypeLabelProps,
  ListRow,
  type ListRowProps,
} from './rows.tsx';

export { Tree, type TreeProps, TreeItem, type TreeItemProps } from './tree.tsx';

export { Sheet, type SheetProps, PaperSheet, type PaperSheetProps } from './sheets.tsx';

export { Page, type PageProps } from './page.tsx';

export { Field, Input, Select, TextArea, type FieldProps, type InputProps, type SelectProps, type TextAreaProps } from './fields.tsx';

export { Checkbox, Switch, type CheckboxProps, type SwitchProps } from './check-controls.tsx';

export { EmptyNotice, type EmptyNoticeProps } from './notice.tsx';

export { Dialog, type DialogProps } from './dialog.tsx';

export {
  ColumnHead,
  type ColumnHeadProps,
  ColumnSearch,
  type ColumnSearchProps,
  InfoTip,
  type InfoTipProps,
  GroupHeading,
  type GroupHeadingProps,
  GroupHead,
  type GroupHeadProps,
  ListColumn,
  type ListColumnProps,
  EmptyPane,
  type EmptyPaneProps,
} from './column.tsx';

export { MasterDetail, type MasterDetailProps } from './master-detail.tsx';

export { DetailHeader, type DetailHeaderProps, ReadingBody, type ReadingBodyProps } from './detail.tsx';

export {
  CanvasBar,
  type CanvasBarProps,
  BannerBar,
  type BannerBarProps,
} from './bars.tsx';

export {
  InlineAskCard,
  type InlineAskCardProps,
  DeliverableCard,
  type DeliverableCardProps,
} from './cards.tsx';

export { OverlayDrawer, type OverlayDrawerProps } from './drawer.tsx';

export { FilterPopover, type FilterPopoverProps, FilterChip, type FilterChipProps } from './filters.tsx';

export { Indicator, type IndicatorProps, IndicatorRow } from './indicators.tsx';

export { ChartFrame, type ChartFrameProps, ChartGrid } from './chart-frame.tsx';

export { BarTable, type BarTableProps, type BarTableColumn, type BarTableCell } from './bar-table.tsx';

export { FilterBar, type FilterBarProps, type FilterBarItem } from './filter-bar.tsx';

export { ColumnChart, type ColumnChartProps, type ChartSeries } from './charts/columns.tsx';

export { BarChart, type BarChartProps } from './charts/bars.tsx';

export { LineChart, type LineChartProps, AreaChart, type AreaChartProps, Sparkline, type SparklineProps } from './charts/lines.tsx';

export { type RightAxis, type TimeAxis } from './charts/cartesian.tsx';

export { foldSeries, seriesLegend, LEGEND_MAX, type LegendItem } from './charts/series-legend.ts';

export { periodLabel, timeWords, TIME_WORD_KEYS, type TimeGrain, type TimeWords, type TimeWordKey } from './charts/time-axis.ts';

export { DonutChart, type DonutChartProps } from './charts/donut.tsx';

export { CalendarChart, type CalendarChartProps } from './charts/calendar.tsx';

export { FunnelChart, type FunnelChartProps, type FunnelStep } from './charts/funnel.tsx';

export {
  TimelineChart,
  type TimelineChartProps,
  type TimelineTexts,
  type TimelineNavTexts,
  type TimelineEvent,
  type TimelineLane,
  type TimelineLevel,
  timelineTable,
} from './charts/timeline.tsx';

export {
  NetworkChart,
  type NetworkChartProps,
  type NetworkTexts,
  type NetNode,
  type NetEdge,
  type NodeKind,
  networkTable,
} from './charts/network.tsx';

export {
  PeriodChart,
  type PeriodChartProps,
  type PeriodTexts,
  type PeriodSelection,
  type Period,
  type PeriodLane,
  type Milestone,
  periodTable,
} from './charts/periods.tsx';

export { type ChartColor, type ChartHeight, nthColor } from './charts/scale.ts';
