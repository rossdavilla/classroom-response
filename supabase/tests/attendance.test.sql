-- Tests for attendance: start/stop, the rotating code, check-in with the
-- location area, flags, wrong-code lockout, and who can see what.
-- Run with:  scripts/test-remote.sh
--
-- The whole file runs in one transaction, so now() (and the 30-second code
-- window) stays the same from start to finish.

begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

insert into auth.users (id, email, email_confirmed_at) values
  ('70000000-0000-0000-0000-00000000000a', 'inst7@example.edu', now()),
  ('70000000-0000-0000-0000-000000000001', 's71@example.edu',   now()),
  ('70000000-0000-0000-0000-000000000002', 's72@example.edu',   now()),
  ('70000000-0000-0000-0000-000000000003', 's73@example.edu',   now()),
  ('70000000-0000-0000-0000-000000000004', 's74@example.edu',   now()),
  ('70000000-0000-0000-0000-000000000005', 's75@example.edu',   now()),
  ('70000000-0000-0000-0000-000000000009', 'outsider@example.edu', now());

insert into public.instructors (user_id, name) values
  ('70000000-0000-0000-0000-00000000000a', 'Instructor');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c7000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-00000000000a', 'Course', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', '701', 'S1', '70000000-0000-0000-0000-000000000001'),
  ('b7000000-0000-0000-0000-000000000002', 'c7000000-0000-0000-0000-000000000001', '702', 'S2', '70000000-0000-0000-0000-000000000002'),
  ('b7000000-0000-0000-0000-000000000003', 'c7000000-0000-0000-0000-000000000001', '703', 'S3', '70000000-0000-0000-0000-000000000003'),
  ('b7000000-0000-0000-0000-000000000004', 'c7000000-0000-0000-0000-000000000001', '704', 'S4', '70000000-0000-0000-0000-000000000004'),
  ('b7000000-0000-0000-0000-000000000005', 'c7000000-0000-0000-0000-000000000001', '705', 'S5', '70000000-0000-0000-0000-000000000005');

insert into public.class_sessions (id, course_id, session_date) values
  ('d7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', '2027-01-22');

insert into public.questions (id, session_id, prompt, options) values
  ('e7000000-0000-0000-0000-000000000001', 'd7000000-0000-0000-0000-000000000001', 'Q', '["A","B"]');

-- The right code for this transaction's 30-second window, and a wrong one.
create temp table _att (code text, wrong text);
insert into _att
  select c, lpad(((c::int + 1) % 10000)::text, 4, '0')
  from (select private.attendance_code(code_seed, private.code_window()) as c
        from public.session_secrets where session_id = 'd7000000-0000-0000-0000-000000000001') x;
grant select on _att to public;

select is((select participation_points from public.questions where id = 'e7000000-0000-0000-0000-000000000001'),
  0.50::numeric(6,2), 'New questions are worth 0.5 for answering');
select is((select geofence_radius_m from public.courses where id = 'c7000000-0000-0000-0000-000000000001'),
  200, 'The check-in area radius defaults to 200 m');
select ok((select code ~ '^[0-9]{4}$' from _att), 'The code is 4 digits');
select isnt(private.attendance_code('seed', 1), private.attendance_code('seed', 2),
  'The code changes from one 30-second window to the next');
select ok(abs(private.distance_m(37.3660, -120.4246, 37.3669, -120.4246) - 100) < 1,
  'Distance between two points is right (0.0009 degrees of latitude = 100 m)');

------------------------------------------------------------------------------
-- Before attendance starts
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';

select throws_ok(
  $$select * from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3660, -120.4246, 20)$$,
  'P0001', 'Attendance is closed for this class', 'A student can''t check in before attendance starts');
select throws_ok(
  $$select * from public.attendance_code('d7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'A student can''t get the code');
select throws_ok(
  $$select public.start_attendance('d7000000-0000-0000-0000-000000000001', 37.3660, -120.4246, 20)$$,
  '42501', null, 'A student can''t start attendance');

------------------------------------------------------------------------------
-- Instructor starts attendance at their location (accuracy 20 m)
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select lives_ok(
  $$select public.start_attendance('d7000000-0000-0000-0000-000000000001', 37.3660, -120.4246, 20)$$,
  'The instructor can start attendance');
select is((select code from public.attendance_code('d7000000-0000-0000-0000-000000000001')), (select code from _att),
  'The instructor gets the current code');
select is((select radius_m from public.session_secrets where session_id = 'd7000000-0000-0000-0000-000000000001'),
  200, 'The area takes the course''s radius');

------------------------------------------------------------------------------
-- Students check in
------------------------------------------------------------------------------
-- S1: wrong code, then the right code 100 m away -> verified.
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select result from public.check_in('d7000000-0000-0000-0000-000000000001', (select wrong from _att), 37.3669, -120.4246, 20)),
  'wrong_code', 'A wrong code is refused');
select is((select count(*)::int from public.attendance), 0, 'A wrong code doesn''t check the student in');
select is((select location_status from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3669, -120.4246, 20)),
  'verified', 'The right code 100 m from the instructor is verified');
select is((select distance_m::int from public.attendance), 100, 'The distance is stored');
select is((select count(*)::int from public.attendance where accuracy_m is not null and lat is null and lng is null), 1,
  'The student''s coordinates are not stored');

-- S2: 2 km away -> present but flagged; then a reading 300 m away whose
-- 120 m accuracy circle touches the area (300 - 120 - 20 <= 200) -> verified,
-- without typing the code again.
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000002","role":"authenticated"}';
select is((select location_status from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3840, -120.4246, 50)),
  'unverified', 'A check-in 2 km away counts but is flagged');
select is((select location_status from public.check_in('d7000000-0000-0000-0000-000000000001', null, 37.3687, -120.4246, 120)),
  'verified', 'A flagged student can try their location again; an accuracy circle that touches the area passes');

-- S3: no location at all -> flagged as failed.
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000003","role":"authenticated"}';
select is((select location_status from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), null, null, null, 1, 'iPhone', 'Safari')),
  'failed', 'A check-in with no location counts but is flagged');

-- S4: right on top of the instructor, but Precise Location off (5 km accuracy).
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is((select location_status from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3660, -120.4246, 5000)),
  'unverified', 'A very imprecise reading can''t verify');
select is((select count(*)::int from public.attendance), 1, 'A student sees only their own attendance');
select is((select count(*)::int from public.session_secrets), 0, 'A student can''t see the area or the code seed');

-- S5: 10 wrong codes lock the check-in, even with the right code after.
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000005","role":"authenticated"}';
do $$ begin
  for i in 1..10 loop
    perform public.check_in('d7000000-0000-0000-0000-000000000001', (select wrong from _att));
  end loop;
end $$;
select is((select result from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3660, -120.4246, 20)),
  'locked', 'Ten wrong codes lock the student out of this check-in');

-- Someone not on the roster.
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000009","role":"authenticated"}';
select throws_ok(
  $$select * from public.check_in('d7000000-0000-0000-0000-000000000001', (select code from _att), 37.3660, -120.4246, 20)$$,
  '42501', null, 'Someone not on the roster can''t check in');

------------------------------------------------------------------------------
-- Instructor closes attendance and marks a student present by hand
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select lives_ok(
  $$select public.stop_attendance('d7000000-0000-0000-0000-000000000001')$$,
  'The instructor can close attendance');
select lives_ok(
  $$insert into public.attendance (session_id, student_id, location_status)
    values ('d7000000-0000-0000-0000-000000000001', 'b7000000-0000-0000-0000-000000000005', 'manual')$$,
  'The instructor can mark a student present by hand');

set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select throws_ok(
  $$select * from public.check_in('d7000000-0000-0000-0000-000000000001', null, 37.3660, -120.4246, 20)$$,
  'P0001', 'Attendance is closed for this class', 'No one can check in after attendance closes');

select * from finish();
rollback;
