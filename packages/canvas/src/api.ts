/**
 * Canvas → server HTTP surface. Split into per-area modules under
 * `./api/`. This barrel re-exports everything so call-sites can keep
 * importing from `../api.ts`.
 */

export {
  deleteAsset,
  type FolderAsset,
  fetchFolderAssets,
  fetchGeneratedAssets,
  fetchIntents,
  type GeneratedAsset,
  type GenerateRequest,
  generateAsset,
  type IntentPrice,
  MAX_UPLOAD_BYTES,
  uploadAssetFile,
} from "./api/assets.ts";
export {
  type AuthStatus,
  auth,
  type LoginState,
  loginAttemptSucceeded,
} from "./api/auth.ts";
export { cloudDesign } from "./api/cloud-design.ts";
export {
  type BoardCommentCounts,
  type CloudCommentAvailability,
  type CommentArrival,
  type CommentScope,
  type CommentScopeFilter,
  type CommentStatusFilter,
  cloudUnavailableHint,
  comments,
  signInClears,
} from "./api/comments.ts";
export { config, type FolderConfig, fetchConfig } from "./api/config.ts";
export {
  type DesignRule,
  type DesignRules,
  type DesignRulesState,
  designLanguage,
  type SpecimenScheme,
  specimenSrc,
} from "./api/design-language.ts";
export {
  type BoardGroupMeta,
  type BoardMeta,
  type DesignSummary,
  fetchAnnotations,
  fetchBoard,
  fetchComponents,
  fetchDesign,
  fetchNotes,
  fetchScreen,
  fetchSnippet,
  fetchTheme,
  renderUrl,
  type ScreenMeta,
  type SnippetMeta,
} from "./api/discovery.ts";
export { downloadExport, type ExportFormat, type ExportMode } from "./api/export.ts";
export { type FeedbackKind, sendFeedback } from "./api/feedback.ts";
export type { ComponentDiagnostic, ComponentFidelity } from "./api/fidelity.ts";
export {
  fetchHistory,
  type HistoryDepths,
  redo,
  undo,
} from "./api/history.ts";
export { mutate } from "./api/mutate.ts";
export { notes } from "./api/notes.ts";
export { fetchUserPrefs, saveUserPrefs } from "./api/prefs.ts";
export {
  type AgentPublishRequest,
  type GuestInvite,
  type PublishedBoard,
  type PublishGuest,
  type PublishRequest,
  type PublishResult,
  type PublishSlot,
  type PublishState,
  type PublishTargets,
  publish,
} from "./api/publish.ts";
export {
  type RepoCatalogEntry,
  type RepoPropDescriptor,
  repoImportLine,
  repoRenderUrl,
} from "./api/repo.ts";
export {
  fetchSearch,
  type SearchBoardHit,
  type SearchResponse,
  type SearchScreenHit,
  type SearchTextHit,
} from "./api/search.ts";
export { onSignInRequired } from "./api/sign-in-gate.ts";
export { type FontSpec, type StartingPoint, type TypesetSpec, theme } from "./api/theme.ts";
export { fetchUpdateStatus, runUpgrade, type UpdateStatus } from "./api/updates.ts";
