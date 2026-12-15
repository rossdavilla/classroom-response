-- Four more question types, after Top Hat's set:
--
--   word_answer   a word or short phrase (up to 60 characters); results as a
--                 ranked list or a word cloud
--   discussion    a longer written reply (up to 1000 characters); shown on
--                 the projector newest first, never with names
--   click_target  students tap an image 1 to 5 times; results as a heat map.
--                 The answer is JSON: [[x, y], ...] with x and y from 0 to 1.
--   file_upload   a photo or PDF of an in-class activity. The answer is the
--                 file's path in the private "submissions" bucket.
--
-- Images for click-on-target questions live in the private "question-images"
-- bucket under <course_id>/. Student files live in "submissions" under
-- <question_id>/<roster_id>/. Both buckets are private: files are read through
-- short-lived signed links, which storage policies below allow only to the
-- course's instructor and (for question images) its enrolled students, and
-- (for submissions) the student who uploaded the file.

------------------------------------------------------------------------------
-- Questions
------------------------------------------------------------------------------

alter table public.questions drop constraint questions_type_check;
alter table public.questions add constraint questions_type_check
  check (type in ('multiple_choice', 'word_answer', 'discussion', 'click_target', 'file_upload'));

alter table public.questions
  add column image_path text,
  add column max_clicks smallint not null default 1 check (max_clicks between 1 and 5);

alter table public.questions add constraint questions_click_target_image
  check (type <> 'click_target' or image_path is not null);

------------------------------------------------------------------------------
-- Answers: checked by type
------------------------------------------------------------------------------

create or replace function private.validate_response()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_type    text;
  v_options int;
  v_clicks  int;
  v_points  jsonb;
  v_point   jsonb;
begin
  select q.type, jsonb_array_length(q.options), q.max_clicks
    into v_type, v_options, v_clicks
  from public.questions q
  where q.id = new.question_id;

  if v_type = 'multiple_choice' then
    if new.answer !~ '^[A-Z]$' or (ascii(new.answer) - ascii('A')) >= v_options then
      raise exception 'Answer must be one of the question''s options' using errcode = '23514';
    end if;

  elsif v_type = 'word_answer' then
    new.answer := btrim(regexp_replace(new.answer, '\s+', ' ', 'g'));
    if length(new.answer) not between 1 and 60 then
      raise exception 'Answer must be 1 to 60 characters' using errcode = '23514';
    end if;

  elsif v_type = 'discussion' then
    new.answer := btrim(new.answer);
    if length(new.answer) not between 1 and 1000 then
      raise exception 'Reply must be 1 to 1000 characters' using errcode = '23514';
    end if;

  elsif v_type = 'click_target' then
    begin
      v_points := new.answer::jsonb;
    exception when others then
      raise exception 'Clicks must be a list of points' using errcode = '23514';
    end;
    if jsonb_typeof(v_points) <> 'array'
       or jsonb_array_length(v_points) not between 1 and v_clicks then
      raise exception 'Wrong number of clicks' using errcode = '23514';
    end if;
    for v_point in select * from jsonb_array_elements(v_points) loop
      if jsonb_typeof(v_point) <> 'array' or jsonb_array_length(v_point) <> 2
         or jsonb_typeof(v_point -> 0) <> 'number' or jsonb_typeof(v_point -> 1) <> 'number'
         or (v_point ->> 0)::numeric not between 0 and 1
         or (v_point ->> 1)::numeric not between 0 and 1 then
        raise exception 'Each click must be two numbers from 0 to 1' using errcode = '23514';
      end if;
    end loop;

  elsif v_type = 'file_upload' then
    -- Only a file in this student's own folder for this question.
    if new.answer !~ ('^' || new.question_id::text || '/' || new.student_id::text || '/[A-Za-z0-9._-]{1,120}$') then
      raise exception 'Upload path is not this student''s folder' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.validate_response() from public;

------------------------------------------------------------------------------
-- Storage helpers (private schema, used by storage policies)
------------------------------------------------------------------------------

-- Text to uuid without throwing, so a malformed path just fails the policy.
create function private.try_uuid(p text)
returns uuid
language plpgsql immutable set search_path = ''
as $$
begin
  return p::uuid;
exception when others then
  return null;
end;
$$;

-- A file in submissions/<question_id>/<roster_id>/... belongs to that roster row.
create function private.can_upload_submission(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.questions q
    where q.id = private.try_uuid(split_part(p_name, '/', 1))
      and q.type = 'file_upload'
      and private.can_answer(q.id, private.try_uuid(split_part(p_name, '/', 2)))
  );
$$;

create function private.owns_submission(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.is_own_roster_row(private.try_uuid(split_part(p_name, '/', 2)));
$$;

create function private.instructs_submission(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.instructs_course(
    private.question_course(private.try_uuid(split_part(p_name, '/', 1))));
$$;

revoke all on function
  private.try_uuid(text),
  private.can_upload_submission(text),
  private.owns_submission(text),
  private.instructs_submission(text)
from public;
grant execute on function
  private.try_uuid(text),
  private.can_upload_submission(text),
  private.owns_submission(text),
  private.instructs_submission(text)
to authenticated;

------------------------------------------------------------------------------
-- Buckets
------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('question-images', 'question-images', false, 10485760,
     array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('submissions', 'submissions', false, 20971520,
     array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do nothing;

------------------------------------------------------------------------------
-- Storage policies
------------------------------------------------------------------------------

-- question-images/<course_id>/<file>
create policy "Instructors manage question images of their courses"
  on storage.objects for all to authenticated
  using (bucket_id = 'question-images'
         and private.instructs_course(private.try_uuid(split_part(name, '/', 1))))
  with check (bucket_id = 'question-images'
         and private.instructs_course(private.try_uuid(split_part(name, '/', 1))));

create policy "Students read question images of their courses"
  on storage.objects for select to authenticated
  using (bucket_id = 'question-images'
         and private.enrolled_in(private.try_uuid(split_part(name, '/', 1))));

-- submissions/<question_id>/<roster_id>/<file>
create policy "Students upload to their own folder while the question is open"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'submissions' and private.can_upload_submission(name));

create policy "Students read their own submissions"
  on storage.objects for select to authenticated
  using (bucket_id = 'submissions' and private.owns_submission(name));

create policy "Instructors read and delete submissions in their courses"
  on storage.objects for select to authenticated
  using (bucket_id = 'submissions' and private.instructs_submission(name));

create policy "Instructors delete submissions in their courses"
  on storage.objects for delete to authenticated
  using (bucket_id = 'submissions' and private.instructs_submission(name));
