-- Exam camera: still photos of a student's workspace while they take an exam
-- on their computer (page: web/exam/, instructor's Exams tab).
--
--   * Nothing is collected unless the instructor creates an exam and opens it.
--   * Students can only add photos: they can't read, replace or delete any.
--   * The time each photo reached the server (storage.objects.created_at) is
--     the evidence; the phone's own clock is only used to order the photos.
--   * Starting, finishing and reporting an interruption go through security
--     definer functions. Interruptions can be added but never changed.
--
-- NOTE: the campuses' FERPA approval (Dec 2026) covers participation and
-- attendance only. Exam photos need their own approval before real use.

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------
create table public.exams (
  id         uuid primary key default gen_random_uuid(),
  course_id  uuid not null references public.courses (id) on delete cascade,
  title      text not null check (length(trim(title)) between 1 and 120),
  is_open    boolean not null default false,
  opened_at  timestamptz,  -- set by trigger the first time it opens
  closed_at  timestamptz,  -- set by trigger when it closes; cleared if reopened
  created_at timestamptz not null default now()
);
create index exams_course_id_idx on public.exams (course_id);

-- One per student per exam.
create table public.exam_recordings (
  id         uuid primary key default gen_random_uuid(),
  exam_id    uuid not null references public.exams (id) on delete cascade,
  student_id uuid not null references public.roster (id) on delete cascade,
  agreed_at  timestamptz not null default now(),
  started_at timestamptz not null default now(),
  ended_at   timestamptz,  -- set when the student finishes; cleared if they start again
  unique (exam_id, student_id)
);
create index exam_recordings_student_id_idx on public.exam_recordings (student_id);

-- Times the phone itself noticed the camera wasn't working.
create table public.exam_gaps (
  id           uuid primary key default gen_random_uuid(),
  recording_id uuid not null references public.exam_recordings (id) on delete cascade,
  from_at      timestamptz not null,
  to_at        timestamptz not null,
  reason       text not null check (reason in ('left', 'frozen', 'camera', 'storage', 'closed')),
  reported_at  timestamptz not null default now(),
  check (to_at >= from_at),
  unique (recording_id, from_at)
);

create function private.stamp_exam_times()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.opened_at := case when new.is_open then now() end;
    new.closed_at := null;
  elsif new.is_open and not old.is_open then
    new.opened_at := coalesce(old.opened_at, now());
    new.closed_at := null;
  elsif old.is_open and not new.is_open then
    new.closed_at := now();
  end if;
  return new;
end;
$$;
create trigger stamp_exam_times
  before insert or update on public.exams
  for each row execute function private.stamp_exam_times();

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------
create function private.exam_course(p_exam_id uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select course_id from public.exams where id = p_exam_id;
$$;

create function private.instructs_recording(p_recording_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.instructs_course(private.exam_course(r.exam_id))
  from public.exam_recordings r where r.id = p_recording_id;
$$;

-- The signed-in student's running recording for an exam. Still found for 15
-- minutes after the exam closes, so photos waiting on a slow connection land.
create function private.running_recording(p_exam_id uuid)
returns public.exam_recordings
language sql stable security definer set search_path = ''
as $$
  select rec
  from public.exam_recordings rec
  join public.exams e on e.id = rec.exam_id
  join public.roster r on r.id = rec.student_id and r.course_id = e.course_id
  where e.id = p_exam_id
    and r.auth_user_id = (select auth.uid())
    and rec.ended_at is null
    and (e.is_open or e.closed_at > now() - interval '15 minutes');
$$;

-- exam-photos/<exam_id>/<roster_id>/<time in milliseconds>.jpg
create function private.can_upload_exam_photo(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9]{13}\.jpg$'
     and coalesce(
       (private.running_recording(private.try_uuid(split_part(p_name, '/', 1)))).student_id
         = private.try_uuid(split_part(p_name, '/', 2)), false);
$$;

create function private.instructs_exam_photo(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.instructs_course(
    private.exam_course(private.try_uuid(split_part(p_name, '/', 1))));
$$;

-- Deleting an exam would leave its photos where nobody could reach them.
create function private.keep_exam_with_photos()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from storage.objects
             where bucket_id = 'exam-photos' and name like old.id::text || '/%') then
    raise exception 'Delete this exam''s photos first' using errcode = 'P0001';
  end if;
  return old;
end;
$$;
create trigger keep_exam_with_photos
  before delete on public.exams
  for each row execute function private.keep_exam_with_photos();

revoke all on function
  private.stamp_exam_times(), private.keep_exam_with_photos(),
  private.exam_course(uuid), private.instructs_recording(uuid),
  private.running_recording(uuid), private.can_upload_exam_photo(text),
  private.instructs_exam_photo(text)
from public;
grant execute on function
  private.exam_course(uuid), private.instructs_recording(uuid),
  private.can_upload_exam_photo(text), private.instructs_exam_photo(text)
to authenticated;

------------------------------------------------------------------------------
-- Row-level security and grants
------------------------------------------------------------------------------
alter table public.exams enable row level security;
alter table public.exam_recordings enable row level security;
alter table public.exam_gaps enable row level security;

create policy "Instructors manage exams of their courses"
  on public.exams for all to authenticated
  using (private.instructs_course(course_id))
  with check (private.instructs_course(course_id));

create policy "Students read opened exams of their courses"
  on public.exams for select to authenticated
  using (opened_at is not null and private.enrolled_in(course_id));

create policy "Instructors read recordings of their exams"
  on public.exam_recordings for select to authenticated
  using (private.instructs_course(private.exam_course(exam_id)));

create policy "Students read their own recordings"
  on public.exam_recordings for select to authenticated
  using (private.is_own_roster_row(student_id));

create policy "Instructors read interruptions in their exams"
  on public.exam_gaps for select to authenticated
  using (private.instructs_recording(recording_id));

revoke all on table public.exams, public.exam_recordings, public.exam_gaps from anon, authenticated;
grant select, delete on public.exams to authenticated;
grant insert (course_id, title) on public.exams to authenticated;
grant update (title, is_open) on public.exams to authenticated;
grant select on public.exam_recordings, public.exam_gaps to authenticated;

------------------------------------------------------------------------------
-- Photos: private bucket, 1 MB each
------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exam-photos', 'exam-photos', false, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

create policy "Students add exam photos while their recording runs"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'exam-photos' and private.can_upload_exam_photo(name));

create policy "Instructors read exam photos in their courses"
  on storage.objects for select to authenticated
  using (bucket_id = 'exam-photos' and private.instructs_exam_photo(name));

create policy "Instructors delete exam photos in their courses"
  on storage.objects for delete to authenticated
  using (bucket_id = 'exam-photos' and private.instructs_exam_photo(name));

------------------------------------------------------------------------------
-- Student functions
------------------------------------------------------------------------------

-- Start, or pick up again after a crash or an accidental Finish. Returns the
-- server's time so the phone can correct its own clock.
create function public.start_exam_recording(p_exam_id uuid)
returns table (student_id uuid, server_now timestamptz)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_student uuid;
begin
  select r.id into v_student
  from public.exams e
  join public.roster r on r.course_id = e.course_id
  where e.id = p_exam_id and e.is_open and r.auth_user_id = auth.uid();
  if v_student is null then
    raise exception 'This exam isn''t open' using errcode = '42501';
  end if;
  insert into public.exam_recordings (exam_id, student_id)
  values (p_exam_id, v_student)
  on conflict (exam_id, student_id) do update set ended_at = null;
  return query select v_student, clock_timestamp();
end;
$$;

create function public.log_exam_gap(p_exam_id uuid, p_from timestamptz, p_to timestamptz, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := (private.running_recording(p_exam_id)).id;
begin
  if v_id is null then
    raise exception 'No exam camera is running' using errcode = '42501';
  end if;
  if (select count(*) from public.exam_gaps g where g.recording_id = v_id) >= 1000 then
    return;
  end if;
  insert into public.exam_gaps (recording_id, from_at, to_at, reason)
  values (v_id, p_from, greatest(p_from, p_to), p_reason)
  on conflict (recording_id, from_at) do nothing;
end;
$$;

create function public.finish_exam_recording(p_exam_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.exam_recordings set ended_at = now()
  where id = (private.running_recording(p_exam_id)).id;
end;
$$;

------------------------------------------------------------------------------
-- Instructor: photos received per student, by the server's clock
------------------------------------------------------------------------------
create function public.exam_progress(p_exam_id uuid)
returns table (student_id uuid, photos integer, bytes bigint, last_photo_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not coalesce(private.instructs_course(private.exam_course(p_exam_id)), false) then
    raise exception 'Not your exam' using errcode = '42501';
  end if;
  return query
    select private.try_uuid(split_part(o.name, '/', 2)), count(*)::integer,
           coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint, max(o.created_at)
    from storage.objects o
    where o.bucket_id = 'exam-photos' and o.name like p_exam_id::text || '/%'
    group by 1;
end;
$$;

revoke all on function
  public.start_exam_recording(uuid), public.finish_exam_recording(uuid),
  public.log_exam_gap(uuid, timestamptz, timestamptz, text), public.exam_progress(uuid)
from public, anon;
grant execute on function
  public.start_exam_recording(uuid), public.finish_exam_recording(uuid),
  public.log_exam_gap(uuid, timestamptz, timestamptz, text), public.exam_progress(uuid)
to authenticated;
