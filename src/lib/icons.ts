const paths: Record<string, string> = {
  home: "M3 11 12 3l9 8v10h-6v-7H9v7H3Z",
  game: "M7 6h10q3 0 4 5l1 6c0 4-3 4-6-1H8c-3 5-6 5-6 1l1-6q1-5 4-5ZM6 11h4M8 9v4m7-1h.3m2-2h.3",
  people:
    "M16 21v-2a6 5 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 3q4 1 4 6",
  book: "M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15",
  person: "M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M4 22q0-7 8-7t8 7",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  moon: "M20 15A9 9 0 0 1 9 3a9.5 9.5 0 1 0 11 12Z",
  heart: "M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6Z",
  out: "M5 19 19 5M7 5h12v12",
  right: "M3 12h18m-8-8 8 8-8 8",
  back: "M15 5l-7 7 7 7",
  close: "M5 5l14 14M5 19 19 5",
  play: "M7 4v16l13-8Z",
  pause: "M7 5h2v14H7Zm8 0h2v14h-2Z",
  prev: "M5 5v14m14 0L6 12l13-7Z",
  next: "M19 5v14M5 5l13 7-13 7Z",
  repeat: "M18 3l3 3-3 3M3 11q0-5 5-5h13M6 15l-3 3 3 3m15-8q0 5-5 5H3",
  shuffle:
    "M2 6h3c6 0 8 12 13 12h3l-3-3m3 3-3 3M2 18h3q3 0 5-4m4-5q2-3 4-3h3l-3-3m3 3-3 3",
};
export function icon(k: string) {
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="' +
    (["play", "pause"].includes(k) ? "currentColor" : "none") +
    '" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[k] +
    '"/></svg>'
  );
}
Object.assign(paths, {
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 7l-2 7-7 3 3-7Z",
  spark: "M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z",
  layers: "M2 8l10-6 10 6-10 6ZM2 12l10 6 10-6M2 16l10 6 10-6",
  atom: "M22 12a10 4 0 1 1-20 0 10 4 0 1 1 20 0M17 20.66a10 4 60 1 1-10-17.32A10 4 60 1 1 17 20.66M7 20.66A10 4 120 1 1 17 3.34 10 4 120 1 1 7 20.66M12 12h.1",
  code: "M7 6l-5 6 5 6M17 6l5 6-5 6M14 3l-4 18",
  pane: "M3 4h18v16H3ZM3 9h18M12 9v11",
  orbit:
    "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M6 6a8 8 0 0 0 0 12M18 6a8 8 0 0 1 0 12M3 3q-5 9 0 18M21 3q5 9 0 18",
  rss: "M4 4a16 16 0 0 1 16 16M4 10a10 10 0 0 1 10 10M7 18a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  pen: "M3 21l1-5L17 3q1-1 3 1t1 3L8 20ZM14 6l4 4",
  peak: "M2 20l7-14 4 8 3-5 6 11ZM7 10l2 2 2-2",
});
paths.share =
  "M20 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 11l5-4M9 13l5 4";
paths.comment = "M21 11a9 8 0 0 1-12 8L4 21l1-5a9 8 0 1 1 16-5Z";
paths.calendar = "M3 5h18v16H3ZM3 10h18M8 3v4m8-4v4";
paths.git =
  "M9 21v-3C4 20 5 16 3 15m12 6v-4c0-1-.5-2-1-2 4-.5 6-2 6-6 0-1-.5-2-1.5-3 .5-1 .5-2 0-3l-4 2a12 12 0 0 0-5 0l-4-2q-.8 1.5 0 3C2 10 4 15 10 15q-1 1-1 3";
