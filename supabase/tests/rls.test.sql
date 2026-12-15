-- Row-level security tests for the initial schema.
-- Run with:  supabase test db   (local)   or   supabase test db --linked   (hosted)
-- Everything runs inside one transaction and is rolled back at the end,
-- so no test data is left behind.

begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

------------------------------------------------------------------------------
-- Fixtures (created as the database owner, which bypasses RLS)
------------------------------------------------------------------------------
-- Users
--   A  = instructor of course C1        B  = instructor of course C2
--   S1 = student in C1                  S2 = another student in C1
--   S3 = student in C2                  O  = signed in, on no roster

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'instructor-a@example.edu'),
  ('00000000-0000-0000-0000-00000000000b', 'instructor-b@example.edu'),
  ('00000000-0000-0000-0000-000000000001', 's1@example.edu'),
  ('00000000-0000-0000-0000-000000000002', 's2@example.edu'),
  ('00000000-0000-0000-0000-000000000003', 's3@example.edu'),
  ('00000000-0000-0000-0000-0000000000ff', 'outsider@example.edu');

insert into public.instructors (user_id, name) values
  ('00000000-0000-0000-0000-00000000000a', 'Instructor A'),
  ('00000000-0000-0000-0000-00000000000b', 'Instructor B');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Course 1', 'Campus', 'Spring 2027'),
  ('c0000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b', 'Course 2', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', '101', 'Student One',   '00000000-0000-0000-0000-000000000001'),
  ('a0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', '102', 'Student Two',   '00000000-0000-0000-0000-000000000002'),
  ('a0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000002', '103', 'Student Three', '00000000-0000-0000-0000-000000000003');

insert into public.class_sessions (id, course_id, session_date) values
  ('d0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', '2027-01-20'),
  ('d0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002', '2027-01-20');

-- Q1 open, Q2 not yet opened, Q3 opened and closed (all in C1); Q4 open in C2.
insert into public.questions (id, session_id, prompt, options, is_open, opened_at, closed_at) values
  ('e0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', 'Q1', '["A","B"]', true,  null, null),
  ('e0000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000001', 'Q2', '["A","B"]', false, null, null),
  ('e0000000-0000-0000-0000-000000000003', 'd0000000-0000-0000-0000-000000000001', 'Q3', '["A","B"]', false, now() - interval '10 minutes', now() - interval '5 minutes'),
  ('e0000000-0000-0000-0000-000000000004', 'd0000000-0000-0000-0000-000000000002', 'Q4', '["A","B"]', true,  null, null);

insert into public.answer_keys (question_id, correct_answer) values
  ('e0000000-0000-0000-0000-000000000001', 'B'),
  ('e0000000-0000-0000-0000-000000000003', 'A');

insert into public.responses (question_id, student_id, answer) values
  ('e0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000002', 'A'),  -- S2 on Q3
  ('e0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000003', 'B');  -- S3 on Q4

insert into public.attendance (session_id, student_id, location_status) values
  ('d0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'unverified');

-- Triggers did their jobs
select is((select count(*) from public.session_secrets where session_id::text like 'd0000000-%'), 2::bigint,
  'A code seed is created for each class session');
select isnt((select opened_at from public.questions where id = 'e0000000-0000-0000-0000-000000000001'), null,
  'Opening a question stamps opened_at');

------------------------------------------------------------------------------
-- Student S1
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';

select is((select count(*) from public.roster), 1::bigint,
  'Student sees only their own roster row');
select is((select count(*) from public.courses), 1::bigint,
  'Student sees only the course they are enrolled in');
select is((select count(*) from public.class_sessions), 1::bigint,
  'Student sees only their course''s class sessions');
select is((select count(*) from public.session_secrets), 0::bigint,
  'Student cannot read any rotating-code seed');
select is((select count(*) from public.instructors), 0::bigint,
  'Student cannot read the instructors list');
select results_eq(
  $$select prompt from public.questions order by prompt$$,
  $$values ('Q1'), ('Q3')$$,
  'Student sees opened questions in their course only (not unopened Q2, not other course''s Q4)');
select results_eq(
  $$select question_id from public.answer_keys$$,
  $$values ('e0000000-0000-0000-0000-000000000003'::uuid)$$,
  'Student sees the answer key of the closed question only, not the open one');
select is((select count(*) from public.responses), 0::bigint,
  'Student cannot see other students'' responses');
select is((select count(*) from public.attendance), 0::bigint,
  'Student cannot see other students'' attendance');

select lives_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'A')$$,
  'Student can answer an open question');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'B')$$,
  '23505', null,
  'Student cannot answer the same question twice');
select lives_ok(
  $$update public.responses set answer = 'B'
    where question_id = 'e0000000-0000-0000-0000-000000000001'$$,
  'Student can change their answer while the question is open');
select results_eq(
  $$select answer from public.responses$$,
  $$values ('B')$$,
  'Student sees exactly one response, their own, with the changed answer');
select throws_ok(
  $$update public.responses set submitted_at = '2020-01-01'$$,
  '42501', null,
  'Student cannot change the submission time');
select throws_ok(
  $$update public.responses set question_id = 'e0000000-0000-0000-0000-000000000003'$$,
  '42501', null,
  'Student cannot move their answer to another question');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'A')$$,
  '42501', null,
  'Student cannot answer a question that has not been opened');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'A')$$,
  '42501', null,
  'Student cannot answer a closed question');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'A')$$,
  '42501', null,
  'Student cannot answer as another student');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001', 'A')$$,
  '42501', null,
  'Student cannot answer a question in a course they are not in');
select throws_ok(
  $$insert into public.attendance (session_id, student_id, location_status)
    values ('d0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'verified')$$,
  '42501', null,
  'Student cannot mark their own attendance directly');
select throws_ok(
  $$insert into public.courses (name, campus, term) values ('Fake', 'X', 'Y')$$,
  '42501', null,
  'Student cannot create a course');

-- These should silently change nothing; checked below as the owner.
update public.roster set auth_user_id = '00000000-0000-0000-0000-000000000001'
  where id = 'a0000000-0000-0000-0000-000000000002';
delete from public.questions;

------------------------------------------------------------------------------
-- Signed-in outsider (on no roster)
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000ff","role":"authenticated"}';

select is((select count(*) from public.courses), 0::bigint,
  'Outsider sees no courses');
select is((select count(*) from public.questions), 0::bigint,
  'Outsider sees no questions');
select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'A')$$,
  '42501', null,
  'Outsider cannot answer using a student''s roster row');

------------------------------------------------------------------------------
-- Instructor B (owns C2 only)
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}';

select is((select count(*) from public.roster), 1::bigint,
  'Instructor B sees only their own course''s roster');
select is((select count(*) from public.responses), 1::bigint,
  'Instructor B sees only their own course''s responses');
select is((select count(*) from public.session_secrets), 1::bigint,
  'Instructor B sees only their own sessions'' code seeds');

------------------------------------------------------------------------------
-- Instructor A (owns C1)
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select is((select count(*) from public.roster), 2::bigint,
  'Instructor A sees the full C1 roster');
select is((select count(*) from public.responses), 2::bigint,
  'Instructor A sees every response in C1');
select is((select count(*) from public.attendance), 1::bigint,
  'Instructor A sees attendance in C1');
select is((select count(*) from public.answer_keys), 2::bigint,
  'Instructor A sees all C1 answer keys, including for the open question');
select lives_ok(
  $$update public.questions set is_open = true where id = 'e0000000-0000-0000-0000-000000000002'$$,
  'Instructor A can open a question');

-- S1 can now see Q2
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*) from public.questions where prompt = 'Q2'), 1::bigint,
  'Student sees a question once the instructor opens it');

------------------------------------------------------------------------------
-- Signed-out visitor (anon)
------------------------------------------------------------------------------
set local role anon;
set local request.jwt.claims to '{"role":"anon"}';

select throws_ok(
  $$select * from public.courses$$,
  '42501', null,
  'Signed-out visitors cannot read anything');

------------------------------------------------------------------------------
-- Back to the owner: confirm the silent attempts above changed nothing
------------------------------------------------------------------------------
reset role;

select is((select auth_user_id from public.roster where id = 'a0000000-0000-0000-0000-000000000002'),
  '00000000-0000-0000-0000-000000000002'::uuid,
  'Student could not link themselves to another student''s roster row');
select is((select count(*) from public.questions where id::text like 'e0000000-%'), 4::bigint,
  'Student could not delete questions');

select * from finish();
rollback;
