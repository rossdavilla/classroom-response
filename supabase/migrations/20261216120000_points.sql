-- Points for each question, a title for each class day, and per-student
-- score changes by the instructor.
--
-- * questions.participation_points: earned for answering at all.
-- * questions.correctness_points: earned on top for a correct answer, when
--   the question has one (multiple choice with a key, or a word answer with
--   accepted answers). Questions without a correct answer only use
--   participation points.
-- * class_sessions.title: the name shown on the class-day folder ("Repairing
--   (part 2)"); optional.
-- * score_overrides: the instructor's own score for one student on one
--   question (for example after grading an uploaded file), replacing the
--   calculated one. Students can read their own; only the course's
--   instructor can change them.
--
-- Scores themselves are calculated in the browser from these numbers, the
-- student's answer and the answer key, so nothing needs recalculating when
-- the instructor changes a question's points.

alter table public.class_sessions add column title text check (length(title) <= 120);

alter table public.questions
  add column participation_points numeric(6,2) not null default 1 check (participation_points >= 0),
  add column correctness_points   numeric(6,2) not null default 1 check (correctness_points >= 0);

create table public.score_overrides (
  question_id uuid not null references public.questions (id) on delete cascade,
  student_id  uuid not null references public.roster (id) on delete cascade,
  points      numeric(6,2) not null check (points >= 0),
  updated_at  timestamptz not null default now(),
  primary key (question_id, student_id)
);
create index score_overrides_student_id_idx on public.score_overrides (student_id);

alter table public.score_overrides enable row level security;

create policy "Instructors manage score changes in their courses"
  on public.score_overrides for all to authenticated
  using (private.instructs_course(private.question_course(question_id)))
  with check (private.instructs_course(private.question_course(question_id)));

create policy "Students read their own score changes"
  on public.score_overrides for select to authenticated
  using (private.is_own_roster_row(student_id));

revoke all on table public.score_overrides from anon, authenticated;
grant select, insert, update, delete on public.score_overrides to authenticated;
