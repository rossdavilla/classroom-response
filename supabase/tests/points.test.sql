-- Tests for question points, class-day titles and score changes.
-- Run with:  scripts/test-remote.sh

begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, email, email_confirmed_at) values
  ('40000000-0000-0000-0000-00000000000a', 'inst4@example.edu', now()),
  ('40000000-0000-0000-0000-000000000001', 's41@example.edu',   now()),
  ('40000000-0000-0000-0000-000000000002', 's42@example.edu',   now());

insert into public.instructors (user_id, name) values
  ('40000000-0000-0000-0000-00000000000a', 'Instructor');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c4000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-00000000000a', 'Course', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b4000000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-000000000001', '501', 'Student One', '40000000-0000-0000-0000-000000000001'),
  ('b4000000-0000-0000-0000-000000000002', 'c4000000-0000-0000-0000-000000000001', '502', 'Student Two', '40000000-0000-0000-0000-000000000002');

insert into public.class_sessions (id, course_id, session_date, title) values
  ('d4000000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-000000000001', '2027-01-22', 'Repairing (part 2)');

insert into public.questions (id, session_id, prompt, options, is_open, opened_at, closed_at) values
  ('e4000000-0000-0000-0000-000000000001', 'd4000000-0000-0000-0000-000000000001', 'Q', '["A","B"]', false, now(), now());

select is((select participation_points from public.questions where id = 'e4000000-0000-0000-0000-000000000001'), 0.50::numeric(6,2),
  'Participation points default to 0.5');
select is((select correctness_points from public.questions where id = 'e4000000-0000-0000-0000-000000000001'), 0.50::numeric(6,2),
  'Correctness points default to 0.5');
select throws_ok(
  $$update public.questions set participation_points = -1 where id = 'e4000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'Negative points are rejected');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.score_overrides'::regclass),
  'Score changes have row-level security on');

------------------------------------------------------------------------------
-- Instructor
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"40000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select lives_ok(
  $$insert into public.score_overrides (question_id, student_id, points) values
      ('e4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 2.5),
      ('e4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000002', 1)$$,
  'The instructor can set a student''s score');
select lives_ok(
  $$update public.questions set participation_points = 2, correctness_points = 3
    where id = 'e4000000-0000-0000-0000-000000000001'$$,
  'The instructor can change a question''s points');

------------------------------------------------------------------------------
-- Student S1
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"40000000-0000-0000-0000-000000000001","role":"authenticated"}';

select is((select count(*)::int from public.score_overrides), 1,
  'A student sees only their own score changes');
select is((select points from public.score_overrides), 2.50::numeric(6,2),
  'A student can read their own score change');

update public.score_overrides set points = 99;
select is((select points from public.score_overrides), 2.50::numeric(6,2),
  'A student cannot change their own score');

select throws_ok(
  $$insert into public.score_overrides (question_id, student_id, points)
    values ('e4000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000001', 5)$$,
  '42501', null, 'A student cannot add a score');

update public.questions set participation_points = 50;
reset role;
select is((select participation_points from public.questions where id = 'e4000000-0000-0000-0000-000000000001'), 2.00::numeric(6,2),
  'A student cannot change a question''s points');

select * from finish();
rollback;
