export type OverviewKind = "post" | "moment" | "project" | "project-changelog";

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
}
