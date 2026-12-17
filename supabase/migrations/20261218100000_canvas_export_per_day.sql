-- Canvas export, one class day at a time (Ross's request, Dec 16, 2026).
--
-- Each class day is exported to its own Canvas column, named after the day
-- ("Jan 22: Attraction"). The header is kept on the class day: it's saved
-- the first time the day is exported, so renaming the day later doesn't
-- break the link, and it becomes "Jan 22: Attraction (123456)" once Canvas
-- has created the assignment and Ross brings in a Canvas gradebook export.
-- Reusing that exact header makes each upload update the same assignment.
--
-- Null means the day hasn't been exported yet. The existing instructor-only
-- policy on class_sessions limits changes; students can read their own
-- courses' class days and so this header, which isn't sensitive.
--
-- Replaces courses.canvas_points_column (one running column for the whole
-- course), added earlier the same day and never used by a published page.

alter table public.courses drop column canvas_points_column;

alter table public.class_sessions
  add column canvas_column text
    check (length(btrim(canvas_column)) between 1 and 255
           and canvas_column !~ '[\r\n]');
