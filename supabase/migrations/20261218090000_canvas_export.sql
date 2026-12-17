-- Canvas export (build step 5).
--
-- The Gradebook's "Export for Canvas" writes one running column with each
-- student's in-class points. On the first upload Canvas creates an
-- assignment from the column's name; in every later Canvas export that
-- column's header carries the assignment's ID, e.g. "Monocle Points (123456)".
-- Reusing that exact header makes each upload update the same assignment
-- instead of creating a new one, so the header is kept per course here.
--
-- It is set by the instructor (by hand, or picked from a Canvas export file);
-- the existing "Instructors manage their own courses" policy already limits
-- changes to the course's instructor, and the table-level grants on courses
-- already cover the new column. The header is not sensitive: students can
-- read their own courses and so this column, which is fine.

alter table public.courses
  add column canvas_points_column text not null default 'Monocle Points'
    check (length(btrim(canvas_points_column)) between 1 and 255
           and canvas_points_column !~ '[\r\n]');
