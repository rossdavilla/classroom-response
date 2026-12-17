-- Tests for "Check my setup" (setup_checks, record_setup_check).
-- Run with:  scripts/test-remote.sh

begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

-- A teaches C1 (S1, S2); B teaches C2 (S3); O is signed in but on no roster.
insert into auth.users (id, email, email_confirmed_at) values
  ('60000000-0000-0000-0000-00000000000a', 'inst6a@example.edu', now()),
  ('60000000-0000-0000-0000-00000000000b', 'inst6b@example.edu', now()),
  ('60000000-0000-0000-0000-000000000001', 's61@example.edu',    now()),
  ('60000000-0000-0000-0000-000000000002', 's62@example.edu',    now()),
  ('60000000-0000-0000-0000-000000000003', 's63@example.edu',    now()),
  ('60000000-0000-0000-0000-0000000000ff', 'o6@example.edu',     now());

insert into public.instructors (user_id, name) values
  ('60000000-0000-0000-0000-00000000000a', 'Instructor A'),
  ('60000000-0000-0000-0000-00000000000b', 'Instructor B');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c6000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-00000000000a', 'Course 1', 'Campus', 'Spring 2027'),
  ('c6000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-00000000000b', 'Course 2', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000001', '701', 'Student One',   '60000000-0000-0000-0000-000000000001'),
  ('b6000000-0000-0000-0000-000000000002', 'c6000000-0000-0000-0000-000000000001', '702', 'Student Two',   '60000000-0000-0000-0000-000000000002'),
  ('b6000000-0000-0000-0000-000000000003', 'c6000000-0000-0000-0000-000000000002', '703', 'Student Three', '60000000-0000-0000-0000-000000000003');

select ok((select relrowsecurity from pg_class where oid = 'public.setup_checks'::regclass),
  'Setup checks have row-level security on');

------------------------------------------------------------------------------
-- Student S1: the server decides each result
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-000000000001","role":"authenticated"}';

select is((select result from public.record_setup_check(25, null, false, 'granted', 'iPhone', 'Safari')),
  'passed', 'A reading accurate to 100 m passes');
select is((select result || '/' || coalesce(problem, '') from public.record_setup_check(400)),
  'weak/', 'A reading accurate to 1 km is a weak pass');
select is((select result || '/' || problem from public.record_setup_check(5000)),
  'failed/imprecise', 'A reading less precise than 1 km fails (Precise Location off)');
select is((select result || '/' || problem from public.record_setup_check(null, 1)),
  'failed/denied', 'Permission denied fails');
select is((select result || '/' || problem from public.record_setup_check(20, null, true)),
  'failed/in_app', 'An in-app browser fails even with a good reading');
select is((select result || '/' || problem from public.record_setup_check()),
  'failed/timeout', 'No reading and no error counts as timed out');
select is((select accuracy_m from public.setup_checks where problem = 'in_app'), null::double precision,
  'An in-app browser''s reading is not stored');

select throws_ok(
  $$insert into public.setup_checks (user_id, result) values ('60000000-0000-0000-0000-000000000001', 'passed')$$,
  '42501', null, 'A student cannot write a result directly');
select throws_ok(
  $$delete from public.setup_checks$$,
  '42501', null, 'A student cannot delete their results');

------------------------------------------------------------------------------
-- Student S2: sees only their own
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$select * from public.record_setup_check(60)$$, 'Another student records a test');
select is((select count(*)::int from public.setup_checks), 1,
  'A student sees only their own setup checks');

------------------------------------------------------------------------------
-- Not on a roster
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-0000000000ff","role":"authenticated"}';
select throws_ok($$select * from public.record_setup_check(20)$$,
  '42501', null, 'Someone on no roster cannot record a test');

------------------------------------------------------------------------------
-- Instructors
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.setup_checks), 7,
  'An instructor sees the setup checks of students on their roster');

set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*)::int from public.setup_checks), 0,
  'An instructor cannot see setup checks of students in other courses');

------------------------------------------------------------------------------
-- Too many tests in an hour
------------------------------------------------------------------------------
reset role;
insert into public.setup_checks (user_id, result)
select '60000000-0000-0000-0000-000000000003', 'failed' from generate_series(1, 30);

set local role authenticated;
set local request.jwt.claims to '{"sub":"60000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$select * from public.record_setup_check(20)$$,
  'P0001', null, 'More than 30 tests an hour are refused');

reset role;
select is((select count(*)::int from information_schema.columns
  where table_schema = 'public' and table_name = 'setup_checks' and column_name in ('lat', 'lng', 'latitude', 'longitude')), 0,
  'Setup checks have no place for coordinates');

select * from finish();
rollback;
