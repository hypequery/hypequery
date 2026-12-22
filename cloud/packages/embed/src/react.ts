/**
 * The app's React embed: the provider, workspace, chat, dashboards, hooks and
 * slots the hosted iframe renders (`@hypequery/embed/internal/react`). Not a
 * supported public entry point; it can change in any release.
 */
export { EmbedClient, type EmbedClientOptions, type EmbedToken } from "./client";
export { EmbedProvider, useEmbed, type EmbedProviderProps } from "./context";
export {
  useAnswerData,
  useChatThreads,
  useDashboards,
  useEmbedCatalog,
  useEmbedChat,
  useEmbedDashboard,
  useThreads,
  usageLimitText,
  type ChatThreadsState,
  type DashboardsState,
  type EmbedChatState,
  type EmbedDashboardState,
  type EmbedTurn,
  type DashboardStatus,
  type ThreadsState,
} from "./hooks";
export type {
  ChatEntry,
  ChatTurn,
  ChatView,
  QueuedMessage,
  TurnAnswer,
  TurnStep,
} from "./ui/types";
export { Dashboard, embedDashboardSource, type DashboardProps } from "./embed-dashboard";
export { DashboardLibrary } from "./library";
export { tileFromAnswer } from "./ui/dashboard/lib/edits";
export { AnswerControls } from "./ui/answer-controls";
export { resolveDateRange } from "./ui/query-edit";
export { rowsToCsv } from "./ui/charts";
export {
  AnswerCard,
  EmbedChat,
  describeQuery,
  type AnswerSource,
  type ChartRenderer,
  type EmbedChatProps,
  type EmbedSlots,
  type EmbedActivitySlotProps,
  type EmbedAssistantMessageSlotProps,
  type EmbedComposerSlotProps,
  type EmbedDashboardChangeSlotProps,
  type EmbedEmptyStateSlotProps,
  type EmbedErrorStateSlotProps,
  type EmbedUsageNoticeSlotProps,
  type EmbedUserMessageSlotProps,
} from "./components";
export { turnsOf } from "./hooks";
export { EmbedWorkspace, type EmbedWorkspaceProps } from "./workspace";
export { ThreadList, type ThreadListEntry } from "./ui/thread-list";
export { AnswerChart, AnswerTable } from "./ui/charts";
export { formatLabel, formatValue } from "./format";
export { themeVariables, type EmbedTheme } from "./theme";
export {
  EMBED_PROTOCOL_VERSION,
  EmbedRequestError,
  type Dashboard as StoredDashboard,
  type DashboardChange,
  type DashboardDocument,
  type DashboardSummary,
  type DashboardTile,
  type DashboardVersion,
  type Answer,
  type BrokenTile,
  type CatalogDataset,
  type CatalogDimension,
  type CatalogFilter,
  type CatalogMeasure,
  type DateRange,
  type DateRangePreset,
  type EmbedCatalog,
  type FilterOperator,
  type QueryFailure,
  type QueryFilter,
  type SharedFilter,
  type TileResult,
  type ChartSpec,
  type ChartType,
  type DatasetQuery,
  type HostEvent,
  type Row,
  type ThreadItem,
  type ThreadSummary,
  type TurnEvent,
  type ValueFormat,
} from "./protocol";
