-- Tests for the saved Canvas column header of each class day
-- (class_sessions.canvas_column).
-- Run with:  scripts/test-remote.sh

begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

insert into auth.users (id, email, email_confirmed_at) values
  ('50000000-0000-0000-0000-00000000000a', 'inst5@example.edu',  now()),
  ('50000000-0000-0000-0000-00000000000b', 'inst5b@example.edu', now()),
  ('50000000-0000-0000-0000-000000000001', 's51@example.edu',    now());

insert into public.instructors (user_id, name) values
  ('50000000-0000-0000-0000-00000000000a', 'Instructor'),
  ('50000000-0000-0000-0000-00000000000b', 'Other instructor');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c5000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-00000000000a', 'Course', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b5000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '601', 'Student One', '50000000-0000-0000-0000-000000000001');

insert into public.class_sessions (id, course_id, session_date, title) values
  ('d5000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000001', '2027-01-22', 'Attraction');

select is((select canvas_column from public.class_sessions where id = 'd5000000-0000-0000-0000-000000000001'),
  null, 'A class day has no Canvas column until it is exported');
select throws_ok(
  $$update public.class_sessions set canvas_column = '  ' where id = 'd5000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'A blank column name is rejected');
select throws_ok(
  $$update public.class_sessions set canvas_column = E'Jan 22\nAttraction' where id = 'd5000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'A column name with a line break is rejected');

------------------------------------------------------------------------------
-- Instructor
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"50000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select lives_ok(
  $$update public.class_sessions set canvas_column = 'Jan 22: Attraction (123456)'
    where id = 'd5000000-0000-0000-0000-000000000001'$$,
  'The instructor can save a class day''s Canvas column');

------------------------------------------------------------------------------
-- Another instructor
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"50000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*)::int from public.class_sessions where id = 'd5000000-0000-0000-0000-000000000001'), 0,
  'Another instructor cannot see the class day or its column');
update public.class_sessions set canvas_column = 'Hijacked (1)';

------------------------------------------------------------------------------
-- Student
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"50000000-0000-0000-0000-000000000001","role":"authenticated"}';

select is((select canvas_column from public.class_sessions), 'Jan 22: Attraction (123456)',
  'A student can read their class day''s column name');
update public.class_sessions set canvas_column = 'Changed (999)';

reset role;
select is((select canvas_column from public.class_sessions where id = 'd5000000-0000-0000-0000-000000000001'),
  'Jan 22: Attraction (123456)', 'Neither a student nor another instructor can change the column');
select ok(not exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'courses' and column_name = 'canvas_points_column'),
  'The old course-wide column is gone');

select * from finish();
rollback;
