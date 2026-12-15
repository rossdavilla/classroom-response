-- Tests for public.link_my_roster() (build step 2).
-- Run with:  scripts/test-remote.sh   (or `supabase test db` where Docker is available)

begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

------------------------------------------------------------------------------
-- Fixtures
------------------------------------------------------------------------------
--   C1 allows campus.edu; C2 allows no domains yet.
--   U1 jdoe@campus.edu        -> SIS Login ID match in C1
--   U2 x@campus.edu           -> must type student ID
--   U3 jdoe@gmail.com         -> right username, wrong domain
--   U4 y@campus.edu           -> email never confirmed
--   U5 z@campus.edu           -> guesses student IDs

insert into auth.users (id, email, email_confirmed_at) values
  ('10000000-0000-0000-0000-00000000000a', 'instructor@example.edu', now()),
  ('10000000-0000-0000-0000-000000000001', 'JDoe@Campus.edu',        now()),
  ('10000000-0000-0000-0000-000000000002', 'x@campus.edu',           now()),
  ('10000000-0000-0000-0000-000000000003', 'jdoe@gmail.com',         now()),
  ('10000000-0000-0000-0000-000000000004', 'y@campus.edu',           null),
  ('10000000-0000-0000-0000-000000000005', 'z@campus.edu',           now());

insert into public.instructors (user_id, name) values
  ('10000000-0000-0000-0000-00000000000a', 'Instructor');

insert into public.courses (id, instructor_id, name, campus, term, email_domains) values
  ('c1000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-00000000000a', 'Course 1', 'Campus', 'Spring 2027', '{Campus.EDU}'),
  ('c1000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-00000000000a', 'Course 2', 'Campus', 'Spring 2027', '{}');

insert into public.roster (id, course_id, canvas_user_id, sis_user_id, sis_login_id, name) values
  ('b1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', '201', '1001', 'jdoe',  'Doe, Jane'),
  ('b1000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000001', '202', '1002', 'other', 'Other, Student'),
  ('b1000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000002', '203', '1003', 'jdoe',  'Doe, Jane');

set local role authenticated;

-- U1: automatic match by SIS Login ID (case-insensitive), only where the domain is allowed
set local request.jwt.claims to '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}';
select results_eq(
  $$select course_name from public.link_my_roster()$$,
  $$values ('Course 1')$$,
  'A student whose SIS Login ID matches their email username is linked automatically');

-- U3: same username, wrong domain
set local request.jwt.claims to '{"sub":"10000000-0000-0000-0000-000000000003","role":"authenticated"}';
select is((select count(*) from public.link_my_roster()), 0::bigint,
  'An email from a domain the course does not allow is not linked');

-- U2: no automatic match, then links with their student ID
set local request.jwt.claims to '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}';
select is((select count(*) from public.link_my_roster()), 0::bigint,
  'A student with no SIS Login ID match is not linked automatically');
select results_eq(
  $$select student_name from public.link_my_roster(' 1002 ')$$,
  $$values ('Other, Student')$$,
  'A student can link by typing their student ID');
select is((select count(*) from public.link_my_roster('1001')), 1::bigint,
  'A student cannot claim a second roster row in a course they are already linked to');

-- U5: guesses IDs (including an already-claimed one), then gets locked out
set local request.jwt.claims to '{"sub":"10000000-0000-0000-0000-000000000005","role":"authenticated"}';
select is((select count(*) from public.link_my_roster('1001')), 0::bigint,
  'A student cannot claim a roster row someone else already claimed');
do $$ begin
  for i in 1..4 loop perform public.link_my_roster('9999'); end loop;
end $$;
select throws_ok(
  $$select * from public.link_my_roster('1003')$$,
  'P0001', null,
  'After 5 wrong student IDs in an hour, further tries are refused');
select throws_ok(
  $$select * from private.link_attempts$$,
  '42501', null,
  'Students cannot read or clear the attempt log');

-- U4: unconfirmed email
set local request.jwt.claims to '{"sub":"10000000-0000-0000-0000-000000000004","role":"authenticated"}';
select throws_ok(
  $$select * from public.link_my_roster()$$,
  '42501', null,
  'An unconfirmed email address cannot link');

-- Signed-out visitor
set local role anon;
set local request.jwt.claims to '{"role":"anon"}';
select throws_ok(
  $$select * from public.link_my_roster()$$,
  '42501', null,
  'Signed-out visitors cannot call the linking function');

reset role;

select is(
  (select auth_user_id from public.roster where id = 'b1000000-0000-0000-0000-000000000001'),
  '10000000-0000-0000-0000-000000000001'::uuid,
  'The claimed row still belongs to the student who claimed it first');
select is(
  (select auth_user_id from public.roster where id = 'b1000000-0000-0000-0000-000000000003'),
  null,
  'A course that allows no email domains has no linked students');

select * from finish();
rollback;
