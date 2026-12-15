-- Tests for word answer, discussion, click on target and file upload
-- questions, and the storage rules for question images and student files.
-- Run with:  scripts/test-remote.sh

begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

------------------------------------------------------------------------------
-- Fixtures: instructor A teaches C1. S1 and S2 are enrolled in C1; S3 is a
-- signed-in user with no roster row in C1.
------------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('30000000-0000-0000-0000-00000000000a', 'inst3@example.edu', now()),
  ('30000000-0000-0000-0000-000000000001', 's31@example.edu',   now()),
  ('30000000-0000-0000-0000-000000000002', 's32@example.edu',   now()),
  ('30000000-0000-0000-0000-000000000003', 's33@example.edu',   now());

insert into public.instructors (user_id, name) values
  ('30000000-0000-0000-0000-00000000000a', 'Instructor');

insert into public.courses (id, instructor_id, name, campus, term) values
  ('c3000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-00000000000a', 'Course', 'Campus', 'Spring 2027');

insert into public.roster (id, course_id, canvas_user_id, name, auth_user_id) values
  ('b3000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', '401', 'Student One', '30000000-0000-0000-0000-000000000001'),
  ('b3000000-0000-0000-0000-000000000002', 'c3000000-0000-0000-0000-000000000001', '402', 'Student Two', '30000000-0000-0000-0000-000000000002');

insert into public.class_sessions (id, course_id, session_date) values
  ('d3000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000001', '2027-01-21');

insert into public.questions (id, session_id, prompt, type, image_path, max_clicks, is_open) values
  ('e3000000-0000-0000-0000-000000000001', 'd3000000-0000-0000-0000-000000000001', 'Word',  'word_answer',  null, 1, true),
  ('e3000000-0000-0000-0000-000000000002', 'd3000000-0000-0000-0000-000000000001', 'Disc',  'discussion',   null, 1, true),
  ('e3000000-0000-0000-0000-000000000003', 'd3000000-0000-0000-0000-000000000001', 'Click', 'click_target', 'c3000000-0000-0000-0000-000000000001/target.png', 2, true),
  ('e3000000-0000-0000-0000-000000000004', 'd3000000-0000-0000-0000-000000000001', 'File',  'file_upload',  null, 1, true);

select throws_ok(
  $$insert into public.questions (session_id, prompt, type)
    values ('d3000000-0000-0000-0000-000000000001', 'No image', 'click_target')$$,
  '23514', null,
  'A click-on-target question needs an image');

select ok(
  not exists (select 1 from storage.buckets where id in ('question-images', 'submissions') and public),
  'Both storage buckets are private');

------------------------------------------------------------------------------
-- Instructor uploads the target image
------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims to '{"sub":"30000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select lives_ok(
  $$insert into storage.objects (bucket_id, name)
    values ('question-images', 'c3000000-0000-0000-0000-000000000001/target.png')$$,
  'The instructor can upload a question image for their course');

------------------------------------------------------------------------------
-- Student S1 answers
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"30000000-0000-0000-0000-000000000001","role":"authenticated"}';

insert into public.responses (question_id, student_id, answer)
  values ('e3000000-0000-0000-0000-000000000001', 'b3000000-0000-0000-0000-000000000001', '   Very    supportive  ');
select is(
  (select answer from public.responses where question_id = 'e3000000-0000-0000-0000-000000000001'),
  'Very supportive',
  'A word answer is trimmed and inner spaces collapsed');

select throws_ok(
  $$update public.responses set answer = repeat('x', 61)
    where question_id = 'e3000000-0000-0000-0000-000000000001'$$,
  '23514', null,
  'A word answer over 60 characters is rejected');

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000002', 'b3000000-0000-0000-0000-000000000001', '    ')$$,
  '23514', null,
  'A blank discussion reply is rejected');

select lives_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000002', 'b3000000-0000-0000-0000-000000000001', 'Communication matters.')$$,
  'A discussion reply is accepted');

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000003', 'b3000000-0000-0000-0000-000000000001', 'not json')$$,
  '23514', null,
  'Clicks that are not JSON are rejected');

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000003', 'b3000000-0000-0000-0000-000000000001', '[[0.1,0.1],[0.2,0.2],[0.3,0.3]]')$$,
  '23514', null,
  'More clicks than the question allows are rejected');

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000003', 'b3000000-0000-0000-0000-000000000001', '[[1.2,0.5]]')$$,
  '23514', null,
  'A click outside the image is rejected');

select lives_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000003', 'b3000000-0000-0000-0000-000000000001', '[[0.25,0.5],[0.75,0.5]]')$$,
  'Two clicks inside the image are accepted');

select is(
  (select count(*)::int from storage.objects
   where bucket_id = 'question-images' and name = 'c3000000-0000-0000-0000-000000000001/target.png'),
  1,
  'An enrolled student can see the question image');

select lives_ok(
  $$insert into storage.objects (bucket_id, name)
    values ('submissions', 'e3000000-0000-0000-0000-000000000004/b3000000-0000-0000-0000-000000000001/photo.jpg')$$,
  'A student can upload a file to their own folder');

select throws_ok(
  $$insert into storage.objects (bucket_id, name)
    values ('submissions', 'e3000000-0000-0000-0000-000000000004/b3000000-0000-0000-0000-000000000002/photo.jpg')$$,
  '42501', null,
  'A student cannot upload into another student''s folder');

select throws_ok(
  $$insert into storage.objects (bucket_id, name)
    values ('submissions', 'e3000000-0000-0000-0000-000000000001/b3000000-0000-0000-0000-000000000001/photo.jpg')$$,
  '42501', null,
  'A student cannot upload to a question that is not a file upload');

select lives_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000004', 'b3000000-0000-0000-0000-000000000001',
            'e3000000-0000-0000-0000-000000000004/b3000000-0000-0000-0000-000000000001/photo.jpg')$$,
  'A file answer pointing at the student''s own folder is accepted');

------------------------------------------------------------------------------
-- Student S2 and outsider S3
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"30000000-0000-0000-0000-000000000002","role":"authenticated"}';

select throws_ok(
  $$insert into public.responses (question_id, student_id, answer)
    values ('e3000000-0000-0000-0000-000000000004', 'b3000000-0000-0000-0000-000000000002',
            'e3000000-0000-0000-0000-000000000004/b3000000-0000-0000-0000-000000000001/photo.jpg')$$,
  '23514', null,
  'A file answer pointing at another student''s file is rejected');

select is(
  (select count(*)::int from storage.objects where bucket_id = 'submissions'
     and name like 'e3000000-0000-0000-0000-000000000004/%'),
  0,
  'A student cannot see another student''s uploaded file');

set local request.jwt.claims to '{"sub":"30000000-0000-0000-0000-000000000003","role":"authenticated"}';

select is(
  (select count(*)::int from storage.objects
   where bucket_id = 'question-images' and name like 'c3000000-0000-0000-0000-000000000001/%'),
  0,
  'Someone not enrolled cannot see the course''s question images');

------------------------------------------------------------------------------
-- Instructor sees the student's file
------------------------------------------------------------------------------
set local request.jwt.claims to '{"sub":"30000000-0000-0000-0000-00000000000a","role":"authenticated"}';

select is(
  (select count(*)::int from storage.objects where bucket_id = 'submissions'
     and name like 'e3000000-0000-0000-0000-000000000004/%'),
  1,
  'The instructor can see student files for their course');

select * from finish();
rollback;
