export type OverviewKind = "post" | "moment" | "project" | "project-changelog";

export type AdminReleaseState =
  "disabled" | "idle" | "running" | "ready" | "failed";

export interface AdminReleaseStatus {
  cnb?: { spent: number; left: number; month: string; sn: string };
  enabled: boolean;
  state: AdminReleaseState;
  queued: boolean;
  reason: string | null;
  releaseId: string | null;
  previousReleaseId: string | null;
  sourceCommit: string | null;
  contentRevision: string | null;
  builtAt: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
}

export function disabledReleaseStatus(): AdminReleaseStatus {
  return {
    enabled: false,
    state: "disabled",
    queued: false,
    reason: null,
    releaseId: null,
    previousReleaseId: null,
    sourceCommit: null,
    contentRevision: null,
    builtAt: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}

export interface AdminOverview {
  content: Record<OverviewKind, { published: number; drafts: number }>;
  pending: { comments: number; friends: number; schedules: number };
  recent: {
    id: number;
    kind: OverviewKind;
    title: string;
    updatedAt: number;
  }[];
  scheduled: { id: number; documentId: number; title: string; runAt: number }[];
  release: AdminReleaseStatus;
}
