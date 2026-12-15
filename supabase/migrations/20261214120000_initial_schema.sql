-- Initial schema: instructors, courses, roster, class sessions, questions,
-- answer keys, responses and attendance.
--
-- Security model
--   * Row-level security (RLS) is on for every table.
--   * Nothing is granted automatically: each table starts with all privileges
--     revoked from anon and authenticated, then gets explicit grants.
--     anon (signed-out visitors) gets nothing.
--   * An instructor sees only the courses they own and everything under them.
--   * A student sees only their own roster rows, responses and attendance,
--     plus the courses, class sessions and already-opened questions of the
--     courses they're enrolled in.
--   * Secrets students must never see (the rotating attendance code seed, the
--     correct answer to an open question) live in separate instructor-only
--     tables. Column grants can't hide them, because the instructor and the
--     students both use the "authenticated" role.
--   * Students can't insert attendance directly. Check-in will go through a
--     server-side function (build step 7) that checks the code and location.
--   * Students can't change roster rows. Linking a login to a roster row will
--     go through a server-side function (build step 2).

------------------------------------------------------------------------------
-- Private schema for helper functions (not exposed through the API)
------------------------------------------------------------------------------

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

-- Accounts allowed to create courses. Rows are added by hand in the SQL editor.
create table public.instructors (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

create table public.courses (
  id                uuid primary key default gen_random_uuid(),
  instructor_id     uuid not null default auth.uid()
                      references public.instructors (user_id) on delete restrict,
  name              text not null,
  campus            text not null,
  term              text not null,
  geofence_lat      double precision check (geofence_lat between -90 and 90),
  geofence_lng      double precision check (geofence_lng between -180 and 180),
  geofence_radius_m integer check (geofence_radius_m > 0),
  created_at        timestamptz not null default now()
);
create index courses_instructor_id_idx on public.courses (instructor_id);

-- One row per student per course, filled from a Canvas gradebook export.
create table public.roster (
  id             uuid primary key default gen_random_uuid(),
  course_id      uuid not null references public.courses (id) on delete cascade,
  canvas_user_id text not null,
  sis_user_id    text,
  sis_login_id   text,
  name           text not null,
  section        text,
  auth_user_id   uuid references auth.users (id) on delete set null,
  linked_at      timestamptz,
  created_at     timestamptz not null default now(),
  unique (course_id, canvas_user_id),
  unique (course_id, auth_user_id)
);
create index roster_auth_user_id_idx on public.roster (auth_user_id);

-- One row per class meeting. Named class_sessions to avoid confusion with
-- login sessions.
create table public.class_sessions (
  id                   uuid primary key default gen_random_uuid(),
  course_id            uuid not null references public.courses (id) on delete cascade,
  session_date         date not null,
  attendance_opens_at  timestamptz,
  attendance_closes_at timestamptz,
  created_at           timestamptz not null default now(),
  check (attendance_closes_at is null
         or attendance_opens_at is null
         or attendance_closes_at > attendance_opens_at)
);
create index class_sessions_course_id_idx on public.class_sessions (course_id);

-- Seed for the rotating attendance code. Instructor-only. A row is created
-- automatically for each class session (trigger below).
create table public.session_secrets (
  session_id uuid primary key references public.class_sessions (id) on delete cascade,
  code_seed  text not null default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

create table public.questions (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.class_sessions (id) on delete cascade,
  position   integer not null default 0,
  prompt     text not null,
  type       text not null default 'multiple_choice'
               check (type in ('multiple_choice')),
  options    jsonb not null default '[]'::jsonb
               check (jsonb_typeof(options) = 'array'),
  is_open    boolean not null default false,
  opened_at  timestamptz,  -- set by trigger the first time the question opens
  closed_at  timestamptz,  -- set by trigger when it closes; cleared if reopened
  created_at timestamptz not null default now()
);
create index questions_session_id_idx on public.questions (session_id);

-- Correct answers. Instructor-only while a question is open; students can
-- read a key once its question has closed.
create table public.answer_keys (
  question_id    uuid primary key references public.questions (id) on delete cascade,
  correct_answer text not null
);

create table public.responses (
  id           uuid primary key default gen_random_uuid(),
  question_id  uuid not null references public.questions (id) on delete cascade,
  student_id   uuid not null references public.roster (id) on delete cascade,
  answer       text not null check (length(answer) <= 1000),
  submitted_at timestamptz not null default now(),  -- always set by trigger
  unique (question_id, student_id)
);
create index responses_student_id_idx on public.responses (student_id);

create table public.attendance (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid not null references public.class_sessions (id) on delete cascade,
  student_id      uuid not null references public.roster (id) on delete cascade,
  checked_in_at   timestamptz not null default now(),
  code_entered    text,
  lat             double precision,
  lng             double precision,
  accuracy_m      double precision,
  distance_m      double precision,
  location_status text not null
                    check (location_status in ('verified', 'unverified', 'failed')),
  error_code      smallint,
  device          text,
  browser         text,
  unique (session_id, student_id)
);
create index attendance_student_id_idx on public.attendance (student_id);

------------------------------------------------------------------------------
-- Helper functions used by policies
-- security definer so they can look up course membership without being
-- blocked by RLS themselves; search_path is pinned for safety.
------------------------------------------------------------------------------

create function private.is_instructor()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.instructors where user_id = (select auth.uid())
  );
$$;

create function private.instructs_course(p_course_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.courses
    where id = p_course_id and instructor_id = (select auth.uid())
  );
$$;

create function private.enrolled_in(p_course_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.roster
    where course_id = p_course_id and auth_user_id = (select auth.uid())
  );
$$;

create function private.session_course(p_session_id uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select course_id from public.class_sessions where id = p_session_id;
$$;

create function private.question_course(p_question_id uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.course_id
  from public.questions q
  join public.class_sessions s on s.id = q.session_id
  where q.id = p_question_id;
$$;

create function private.question_is_closed(p_question_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.questions
    where id = p_question_id and not is_open and closed_at is not null
  );
$$;

create function private.is_own_roster_row(p_roster_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.roster
    where id = p_roster_id and auth_user_id = (select auth.uid())
  );
$$;

-- True only if the question is open, the roster row belongs to the signed-in
-- user, and that roster row is in the question's course.
create function private.can_answer(p_question_id uuid, p_student_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.questions q
    join public.class_sessions s on s.id = q.session_id
    join public.roster r on r.course_id = s.course_id
    where q.id = p_question_id
      and q.is_open
      and r.id = p_student_id
      and r.auth_user_id = (select auth.uid())
  );
$$;

------------------------------------------------------------------------------
-- Triggers
------------------------------------------------------------------------------

-- Create the code seed for each new class session.
create function private.create_session_secret()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.session_secrets (session_id) values (new.id);
  return new;
end;
$$;

create trigger class_sessions_create_secret
  after insert on public.class_sessions
  for each row execute function private.create_session_secret();

-- Stamp opened_at / closed_at when a question opens or closes.
create function private.stamp_question_times()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_open then
      new.opened_at := coalesce(new.opened_at, now());
      new.closed_at := null;
    end if;
  elsif new.is_open and not old.is_open then
    new.opened_at := coalesce(old.opened_at, now());
    new.closed_at := null;
  elsif old.is_open and not new.is_open then
    new.closed_at := now();
  end if;
  return new;
end;
$$;

create trigger questions_stamp_times
  before insert or update on public.questions
  for each row execute function private.stamp_question_times();

-- Students can't backdate a response: submitted_at is always the server time.
create function private.stamp_response_time()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.submitted_at := now();
  return new;
end;
$$;

create trigger responses_stamp_time
  before insert or update on public.responses
  for each row execute function private.stamp_response_time();

revoke all on all functions in schema private from public;
grant execute on function
  private.is_instructor(),
  private.instructs_course(uuid),
  private.enrolled_in(uuid),
  private.session_course(uuid),
  private.question_course(uuid),
  private.question_is_closed(uuid),
  private.is_own_roster_row(uuid),
  private.can_answer(uuid, uuid)
to authenticated;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

alter table public.instructors     enable row level security;
alter table public.courses         enable row level security;
alter table public.roster          enable row level security;
alter table public.class_sessions  enable row level security;
alter table public.session_secrets enable row level security;
alter table public.questions       enable row level security;
alter table public.answer_keys     enable row level security;
alter table public.responses       enable row level security;
alter table public.attendance      enable row level security;

-- instructors
create policy "Instructors can read their own instructor row"
  on public.instructors for select to authenticated
  using (user_id = (select auth.uid()));

-- courses
create policy "Instructors manage their own courses"
  on public.courses for all to authenticated
  using (instructor_id = (select auth.uid()))
  with check (instructor_id = (select auth.uid()) and (select private.is_instructor()));

create policy "Students read courses they are enrolled in"
  on public.courses for select to authenticated
  using (private.enrolled_in(id));

-- roster
create policy "Instructors manage rosters of their courses"
  on public.roster for all to authenticated
  using (private.instructs_course(course_id))
  with check (private.instructs_course(course_id));

create policy "Students read their own roster rows"
  on public.roster for select to authenticated
  using (auth_user_id = (select auth.uid()));

-- class_sessions
create policy "Instructors manage sessions of their courses"
  on public.class_sessions for all to authenticated
  using (private.instructs_course(course_id))
  with check (private.instructs_course(course_id));

create policy "Students read sessions of their courses"
  on public.class_sessions for select to authenticated
  using (private.enrolled_in(course_id));

-- session_secrets (no student policy: students can never read these)
create policy "Instructors manage code seeds of their sessions"
  on public.session_secrets for all to authenticated
  using (private.instructs_course(private.session_course(session_id)))
  with check (private.instructs_course(private.session_course(session_id)));

-- questions
create policy "Instructors manage questions of their courses"
  on public.questions for all to authenticated
  using (private.instructs_course(private.session_course(session_id)))
  with check (private.instructs_course(private.session_course(session_id)));

create policy "Students read opened questions of their courses"
  on public.questions for select to authenticated
  using (opened_at is not null
         and private.enrolled_in(private.session_course(session_id)));

-- answer_keys
create policy "Instructors manage answer keys of their courses"
  on public.answer_keys for all to authenticated
  using (private.instructs_course(private.question_course(question_id)))
  with check (private.instructs_course(private.question_course(question_id)));

create policy "Students read answer keys of closed questions in their courses"
  on public.answer_keys for select to authenticated
  using (private.question_is_closed(question_id)
         and private.enrolled_in(private.question_course(question_id)));

-- responses
create policy "Instructors read responses in their courses"
  on public.responses for select to authenticated
  using (private.instructs_course(private.question_course(question_id)));

create policy "Instructors delete responses in their courses"
  on public.responses for delete to authenticated
  using (private.instructs_course(private.question_course(question_id)));

create policy "Students read their own responses"
  on public.responses for select to authenticated
  using (private.is_own_roster_row(student_id));

create policy "Students answer open questions as themselves"
  on public.responses for insert to authenticated
  with check (private.can_answer(question_id, student_id));

create policy "Students change their answer while the question is open"
  on public.responses for update to authenticated
  using (private.can_answer(question_id, student_id))
  with check (private.can_answer(question_id, student_id));

-- attendance (students read only; check-in goes through a function in step 7)
create policy "Instructors manage attendance in their courses"
  on public.attendance for all to authenticated
  using (private.instructs_course(private.session_course(session_id)))
  with check (private.instructs_course(private.session_course(session_id)));

create policy "Students read their own attendance"
  on public.attendance for select to authenticated
  using (private.is_own_roster_row(student_id));

------------------------------------------------------------------------------
-- Grants (explicit; nothing is granted automatically)
------------------------------------------------------------------------------

revoke all on table
  public.instructors, public.courses, public.roster, public.class_sessions,
  public.session_secrets, public.questions, public.answer_keys,
  public.responses, public.attendance
from anon, authenticated;

grant select on public.instructors to authenticated;

grant select, insert, update, delete on
  public.courses, public.roster, public.class_sessions, public.questions,
  public.answer_keys, public.attendance
to authenticated;

-- Seeds are created by trigger; the instructor can read or regenerate them.
grant select, update (code_seed) on public.session_secrets to authenticated;

-- Students may set only these columns; submitted_at comes from the server,
-- and an answer can't be moved to another question or student.
grant select, delete on public.responses to authenticated;
grant insert (question_id, student_id, answer) on public.responses to authenticated;
grant update (answer) on public.responses to authenticated;
