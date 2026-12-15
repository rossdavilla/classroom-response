-- Tests for live polls (build step 3).
-- Run with:  scripts/test-remote.sh   (or `supabase test db` where Docker is available)

begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

------------------------------------------------------------------------------
-- Fixtures: instructor A with course C1; student S1 enrolled.
-- Q1 is open with 3 options (A, B, C).
------------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('20000000-0000-0000-0000-00000000000a', 'inst@example.edu', now()),
  ('20000000-0000-0000-0000-000000000001', 's1@example.edu',   now());

insert into public.instructors (user_id, name) values
  ('20000000-0000-0000-0000-00000000000a', 'Instructor');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c2000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-00000000000a', 'Course', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b2000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', '301', 'Student One', '20000000-0000-0000-0000-000000000001');

insert into public.class_sessions (id, course_id, session_date) values
  ('d2000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', '2027-01-20');

insert into public.questions (id, session_id, prompt, options, is_open) values
  ('e2000000-0000-0000-0000-000000000001', 'd2000000-0000-0000-0000-000000000001', 'Q1', '["Yes","No","Maybe"]', true);

select ok(
  exists (select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'questions'),
  'Questions are published to Realtime');
select ok(
  exists (select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'responses'),
  'Responses are published to Realtime');

------------------------------------------------------------------------------
-- Student S1
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e2000000-0000-0000-0000-000000000001', 'b2000000-0000-0000-0000-000000000001', 'D')$$,
  '23514', null,
  'An answer beyond the options (D on a 3-option question) is rejected');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e2000000-0000-0000-0000-000000000001', 'b2000000-0000-0000-0000-000000000001', 'Yes')$$,
  '23514', null,
  'An answer that is not an option letter is rejected');
select lives_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e2000000-0000-0000-0000-000000000001', 'b2000000-0000-0000-0000-000000000001', 'C')$$,
  'A valid option letter is accepted');
select throws_ok(
  $$update public.responses set answer = 'Z'
    where question_id = 'e2000000-0000-0000-0000-000000000001'$$,
  '23514', null,
  'Changing to an invalid answer is rejected');

-- Students can't open or close questions (no policy lets them; nothing changes).
update public.questions set is_open = false where id = 'e2000000-0000-0000-0000-000000000001';

------------------------------------------------------------------------------
-- Instructor A closes the question; the student can no longer change the answer
------------------------------------------------------------------------------
reset role;
select is((select is_open from public.questions where id = 'e2000000-0000-0000-0000-000000000001'), true,
  'A student cannot close a question');

set local role authenticated;
set local request.jwt.claims to '{"sub":"20000000-0000-0000-0000-00000000000a","role":"authenticated"}';
update public.questions set is_open = false where id = 'e2000000-0000-0000-0000-000000000001';

set local request.jwt.claims to '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';
update public.responses set answer = 'A' where question_id = 'e2000000-0000-0000-0000-000000000001';

reset role;
select is((select answer from public.responses where question_id = 'e2000000-0000-0000-0000-000000000001'), 'C',
  'After the question closes, the student''s answer can no longer change');
select isnt((select closed_at from public.questions where id = 'e2000000-0000-0000-0000-000000000001'), null,
  'Closing a question stamps closed_at');

select * from finish();
rollback;
