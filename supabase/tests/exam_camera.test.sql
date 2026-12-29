-- Tests for the exam camera: who can open exams, record, add photos and see
-- them. Run with:  scripts/test-remote.sh

begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

-- Instructor A teaches C1 (students S1, S2). Instructor B teaches C2 (S3).
insert into auth.users (id, email, email_confirmed_at) values
  ('70000000-0000-0000-0000-00000000000a', 'inst7a@example.edu', now()),
  ('70000000-0000-0000-0000-00000000000b', 'inst7b@example.edu', now()),
  ('70000000-0000-0000-0000-000000000001', 's71@example.edu', now()),
  ('70000000-0000-0000-0000-000000000002', 's72@example.edu', now()),
  ('70000000-0000-0000-0000-000000000003', 's73@example.edu', now());
insert into public.instructors (user_id, name) values
  ('70000000-0000-0000-0000-00000000000a', 'A'), ('70000000-0000-0000-0000-00000000000b', 'B');
insert into public.courses (id, instructor_id, name, campus, term) values
  ('c7000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-00000000000a', 'C1', 'Campus', 'T'),
  ('c7000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-00000000000b', 'C2', 'Campus', 'T');
insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', '701', 'One', '70000000-0000-0000-0000-000000000001'),
  ('b7000000-0000-0000-0000-000000000002', 'c7000000-0000-0000-0000-000000000001', '702', 'Two', '70000000-0000-0000-0000-000000000002'),
  ('b7000000-0000-0000-0000-000000000003', 'c7000000-0000-0000-0000-000000000002', '703', 'Three', '70000000-0000-0000-0000-000000000003');
insert into public.exams (id, course_id, title) values
  ('e7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', 'Exam 1'),
  ('e7000000-0000-0000-0000-000000000002', 'c7000000-0000-0000-0000-000000000001', 'Exam 2');

select ok(not (select public from storage.buckets where id = 'exam-photos'), 'The photo bucket is private');

------------------------------------------------------------------------------
-- Before it opens
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*)::int from public.exams), 0, 'A student cannot see an exam that has not opened');
select throws_ok($$select * from public.start_exam_recording('e7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'A student cannot record an exam that is not open');
select throws_ok($$insert into public.exams (course_id, title) values ('c7000000-0000-0000-0000-000000000001', 'Mine')$$,
  '42501', null, 'A student cannot create an exam');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000000.jpg')$$,
  '42501', null, 'No photos before the exam opens');

set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000b","role":"authenticated"}';
update public.exams set is_open = true where id = 'e7000000-0000-0000-0000-000000000001';
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select ok(not (select is_open from public.exams where id = 'e7000000-0000-0000-0000-000000000001'),
  'Another instructor cannot open the exam');
select lives_ok($$update public.exams set is_open = true where id = 'e7000000-0000-0000-0000-000000000001'$$,
  'The instructor opens the exam');
select ok((select opened_at is not null and closed_at is null from public.exams where id = 'e7000000-0000-0000-0000-000000000001'),
  'Opening is stamped by the server');
select throws_ok($$update public.exams set opened_at = now() where id = 'e7000000-0000-0000-0000-000000000001'$$,
  '42501', null, 'Times cannot be typed in');

------------------------------------------------------------------------------
-- Student S1 records
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*)::int from public.exams), 1, 'A student sees only the opened exam');
update public.exams set is_open = false;
select ok((select is_open from public.exams), 'A student cannot close the exam');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000000.jpg')$$,
  '42501', null, 'No photos before the student starts');
select is((select student_id from public.start_exam_recording('e7000000-0000-0000-0000-000000000001')),
  'b7000000-0000-0000-0000-000000000001'::uuid, 'Starting returns the student''s own roster row');
select lives_ok($$insert into storage.objects (bucket_id, name, metadata) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000000.jpg', '{"size": 50000}')$$,
  'A student adds a photo to their own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000002/1800000000000.jpg')$$,
  '42501', null, 'A student cannot add a photo to another student''s folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/notes.jpg')$$,
  '42501', null, 'File names must be a time');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000002/b7000000-0000-0000-0000-000000000001/1800000000000.jpg')$$,
  '42501', null, 'No photos for an exam that is not open');
select is((select count(*)::int from storage.objects where bucket_id = 'exam-photos'), 0,
  'A student cannot read exam photos, even their own');
select lives_ok($$select public.log_exam_gap('e7000000-0000-0000-0000-000000000001', now() - interval '1 minute', now(), 'left')$$,
  'An interruption is recorded');
select throws_ok($$select public.log_exam_gap('e7000000-0000-0000-0000-000000000001', now(), now(), 'made up')$$,
  '23514', null, 'Unknown reasons are refused');
select throws_ok($$insert into public.exam_gaps (recording_id, from_at, to_at, reason) select id, now(), now(), 'left' from public.exam_recordings$$,
  '42501', null, 'A student cannot write interruptions directly');
select throws_ok($$delete from public.exam_gaps$$, '42501', null, 'A student cannot delete an interruption');
select throws_ok($$update public.exam_recordings set started_at = now()$$, '42501', null, 'A student cannot change a recording');
select throws_ok($$select * from public.exam_progress('e7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'A student cannot see who is recording');

------------------------------------------------------------------------------
-- Other people
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000002","role":"authenticated"}';
select is((select count(*)::int from public.exam_recordings), 0, 'A classmate cannot see the recording');
select is((select count(*)::int from storage.objects where bucket_id = 'exam-photos'), 0, 'A classmate cannot see the photos');
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$select * from public.start_exam_recording('e7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'Someone in another course cannot record this exam');
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*)::int from storage.objects where bucket_id = 'exam-photos')
  + (select count(*)::int from public.exam_recordings) + (select count(*)::int from public.exam_gaps), 0,
  'Another instructor sees nothing');
select throws_ok($$select * from public.exam_progress('e7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'Another instructor cannot see progress');

------------------------------------------------------------------------------
-- The instructor
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select results_eq($$select student_id, photos, bytes from public.exam_progress('e7000000-0000-0000-0000-000000000001')$$,
  $$values ('b7000000-0000-0000-0000-000000000001'::uuid, 1, 50000::bigint)$$, 'The instructor sees photos per student');
select is((select count(*)::int from storage.objects where bucket_id = 'exam-photos')
  + (select count(*)::int from public.exam_gaps), 2, 'The instructor sees the photo and the interruption');
select throws_ok($$delete from public.exams where id = 'e7000000-0000-0000-0000-000000000001'$$,
  'P0001', null, 'An exam with photos cannot be deleted');
select lives_ok($$delete from public.exams where id = 'e7000000-0000-0000-0000-000000000002'$$, 'An exam without photos can be deleted');

------------------------------------------------------------------------------
-- Finishing and closing
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select public.finish_exam_recording('e7000000-0000-0000-0000-000000000001');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000001.jpg')$$,
  '42501', null, 'No photos after finishing');
select * from public.start_exam_recording('e7000000-0000-0000-0000-000000000001');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000002.jpg')$$,
  'Starting again after an accidental Finish works');

set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-00000000000a","role":"authenticated"}';
update public.exams set is_open = false where id = 'e7000000-0000-0000-0000-000000000001';
set local request.jwt.claims to '{"sub":"70000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000003.jpg')$$,
  'Photos still waiting to send land just after the exam closes');
reset role;
alter table public.exams disable trigger stamp_exam_times;
update public.exams set closed_at = now() - interval '16 minutes' where id = 'e7000000-0000-0000-0000-000000000001';
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('exam-photos', 'e7000000-0000-0000-0000-000000000001/b7000000-0000-0000-0000-000000000001/1800000000004.jpg')$$,
  '42501', null, 'No photos 15 minutes after the exam closes');
select throws_ok($$select * from public.start_exam_recording('e7000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'A closed exam cannot be started');

select * from finish();
rollback;
