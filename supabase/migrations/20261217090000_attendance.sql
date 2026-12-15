-- Build step 7: attendance (rotating code + location), and 0.5-point defaults.
--
-- How a check-in works
--   * The instructor starts attendance for a class day. Their browser reads
--     their location, which becomes the center of the check-in area (the
--     instructor is always where the students are). The radius comes from
--     the course (default 200 m).
--   * The projector shows a 4-digit code that changes every 30 seconds.
--     Codes come from the class day's secret seed, so students can't work
--     them out; the current and the previous code are accepted.
--   * A student types the code; their phone sends its best location reading
--     and how accurate it is. The check-in counts as "verified" when the
--     student's accuracy circle touches the area at all:
--         distance - student accuracy - instructor accuracy (max 150 m) <= radius
--     A reading less precise than 1 km (Precise Location off) can't verify.
--   * A right code with an unconfirmed location still counts as present but
--     is flagged ("unverified": outside the area or too imprecise; "failed":
--     no location at all) for the instructor to review. A flagged student
--     can try their location again without retyping the code.
--   * 10 wrong codes per class day locks a student out of that check-in.
--   * The student's coordinates are never stored, only the distance from the
--     area's center and the reported accuracy.

------------------------------------------------------------------------------
-- Points: new questions are worth 0.5 for answering + 0.5 if correct.
-- Questions still at the old 1 + 1 default move to 0.5 + 0.5.
------------------------------------------------------------------------------
alter table public.questions
  alter column participation_points set default 0.5,
  alter column correctness_points   set default 0.5;

update public.questions
   set participation_points = 0.5, correctness_points = 0.5
 where participation_points = 1 and correctness_points = 1;

------------------------------------------------------------------------------
-- Check-in area settings
------------------------------------------------------------------------------
update public.courses set geofence_radius_m = 200 where geofence_radius_m is null;
alter table public.courses
  alter column geofence_radius_m set default 200,
  alter column geofence_radius_m set not null,
  add constraint courses_geofence_radius_max check (geofence_radius_m <= 5000);

comment on column public.courses.geofence_radius_m is
  'Radius of the attendance check-in area, in meters, around the instructor''s location when attendance starts.';
comment on column public.courses.geofence_lat is 'Unused: the check-in area is centered on the instructor each class day.';
comment on column public.courses.geofence_lng is 'Unused: the check-in area is centered on the instructor each class day.';

-- The area for one class day (instructor-only table: students never see it).
alter table public.session_secrets
  add column center_lat        double precision check (center_lat between -90 and 90),
  add column center_lng        double precision check (center_lng between -180 and 180),
  add column center_accuracy_m double precision check (center_accuracy_m >= 0),
  add column radius_m          integer check (radius_m > 0);

-- Attendance is open while attendance_opens_at is set and attendance_closes_at
-- is not.
comment on column public.class_sessions.attendance_opens_at is 'When attendance was last started.';
comment on column public.class_sessions.attendance_closes_at is 'When attendance was closed; null while open.';

-- "manual" = marked present by the instructor.
alter table public.attendance drop constraint attendance_location_status_check;
alter table public.attendance add constraint attendance_location_status_check
  check (location_status in ('verified', 'unverified', 'failed', 'manual'));
alter table public.attendance
  add constraint attendance_accuracy_check check (accuracy_m is null or accuracy_m >= 0),
  add constraint attendance_device_length check (length(device) <= 80 and length(browser) <= 80);

-- Wrong codes (private schema: not reachable through the API).
create table private.check_in_attempts (
  id           bigint generated always as identity primary key,
  user_id      uuid not null,
  session_id   uuid not null,
  attempted_at timestamptz not null default now()
);
create index check_in_attempts_user_session_idx on private.check_in_attempts (user_id, session_id);
revoke all on table private.check_in_attempts from public, anon, authenticated;

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------

-- The 4-digit code for one 30-second window.
create function private.attendance_code(p_seed text, p_window bigint)
returns text
language sql immutable set search_path = ''
as $$
  select lpad((('x' || substr(md5(p_seed || ':' || p_window::text), 1, 8))::bit(32)::bigint % 10000)::text, 4, '0');
$$;

create function private.code_window()
returns bigint
language sql stable set search_path = ''
as $$
  select floor(extract(epoch from now()) / 30)::bigint;
$$;

-- Great-circle distance in meters.
create function private.distance_m(lat1 double precision, lng1 double precision,
                                   lat2 double precision, lng2 double precision)
returns double precision
language sql immutable set search_path = ''
as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

revoke all on function private.attendance_code(text, bigint), private.code_window(),
  private.distance_m(double precision, double precision, double precision, double precision)
  from public, anon, authenticated;

------------------------------------------------------------------------------
-- Instructor: start, stop, and the code to show
------------------------------------------------------------------------------

create function public.start_attendance(p_session_id uuid,
                                        p_lat double precision default null,
                                        p_lng double precision default null,
                                        p_accuracy double precision default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_course uuid := private.session_course(p_session_id);
begin
  if v_course is null or not private.instructs_course(v_course) then
    raise exception 'Only this class''s instructor can take attendance' using errcode = '42501';
  end if;

  -- Re-center the area only when this start has a location reading.
  if p_lat is not null and p_lng is not null then
    update public.session_secrets
       set center_lat = p_lat, center_lng = p_lng,
           center_accuracy_m = greatest(coalesce(p_accuracy, 0), 0),
           radius_m = (select c.geofence_radius_m from public.courses c where c.id = v_course)
     where session_id = p_session_id;
  else
    update public.session_secrets
       set radius_m = (select c.geofence_radius_m from public.courses c where c.id = v_course)
     where session_id = p_session_id;
  end if;

  update public.class_sessions
     set attendance_opens_at = now(), attendance_closes_at = null
   where id = p_session_id;
end;
$$;

create function public.stop_attendance(p_session_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.instructs_course(private.session_course(p_session_id)) then
    raise exception 'Only this class''s instructor can take attendance' using errcode = '42501';
  end if;
  update public.class_sessions
     set attendance_closes_at = greatest(now(), attendance_opens_at + interval '1 millisecond')
   where id = p_session_id and attendance_opens_at is not null and attendance_closes_at is null;
end;
$$;

create function public.attendance_code(p_session_id uuid)
returns table (code text, seconds_left integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_seed text;
begin
  if not private.instructs_course(private.session_course(p_session_id)) then
    raise exception 'Only this class''s instructor can see the code' using errcode = '42501';
  end if;
  select s.code_seed into v_seed from public.session_secrets s where s.session_id = p_session_id;
  return query select private.attendance_code(v_seed, private.code_window()),
                      (30 - (floor(extract(epoch from now()))::bigint % 30))::integer;
end;
$$;

------------------------------------------------------------------------------
-- Student: check in
------------------------------------------------------------------------------

-- result: 'checked_in' (new or improved check-in), 'already' (nothing to
-- improve), 'wrong_code', or 'locked' (too many wrong codes).
create function public.check_in(p_session_id uuid,
                                p_code text default null,
                                p_lat double precision default null,
                                p_lng double precision default null,
                                p_accuracy double precision default null,
                                p_error_code integer default null,
                                p_device text default null,
                                p_browser text default null)
returns table (result text, location_status text, checked_in_at timestamptz, wrong_tries_left integer)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid      uuid := auth.uid();
  v_course   uuid;
  v_open     boolean;
  v_student  uuid;
  v_secret   public.session_secrets%rowtype;
  v_existing public.attendance%rowtype;
  v_tries    integer;
  v_window   bigint;
  v_dist     double precision;
  v_status   text;
  v_rank     constant text[] := array['failed', 'unverified', 'verified', 'manual'];
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select s.course_id, (s.attendance_opens_at is not null and s.attendance_closes_at is null)
    into v_course, v_open
    from public.class_sessions s where s.id = p_session_id;

  select r.id into v_student
    from public.roster r where r.course_id = v_course and r.auth_user_id = v_uid;
  if v_student is null then
    raise exception 'You aren''t on this class''s roster' using errcode = '42501';
  end if;
  if not v_open then
    raise exception 'Attendance is closed for this class' using errcode = 'P0001';
  end if;

  -- Ignore readings that make no sense rather than failing the check-in.
  if p_lat is null or p_lng is null or p_accuracy is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_accuracy < 0 then
    p_lat := null; p_lng := null; p_accuracy := null;
  end if;

  select * into v_secret from public.session_secrets s where s.session_id = p_session_id;
  if p_lat is null then
    v_status := 'failed';
  elsif v_secret.center_lat is null then
    v_status := 'unverified';
  else
    v_dist := private.distance_m(v_secret.center_lat, v_secret.center_lng, p_lat, p_lng);
    v_status := case
      when p_accuracy <= 1000
       and v_dist - p_accuracy - least(coalesce(v_secret.center_accuracy_m, 0), 150)
           <= coalesce(v_secret.radius_m, 200)
      then 'verified' else 'unverified' end;
  end if;

  select * into v_existing from public.attendance a
   where a.session_id = p_session_id and a.student_id = v_student;

  -- Already checked in: the code was checked then. Keep the better location.
  if v_existing.id is not null then
    if array_position(v_rank, v_status) > array_position(v_rank, v_existing.location_status) then
      update public.attendance a
         set location_status = v_status, accuracy_m = p_accuracy, distance_m = v_dist,
             error_code = p_error_code::smallint,
             device = left(p_device, 80), browser = left(p_browser, 80)
       where a.id = v_existing.id;
      return query select 'checked_in'::text, v_status, v_existing.checked_in_at, null::integer;
    else
      return query select 'already'::text, v_existing.location_status, v_existing.checked_in_at, null::integer;
    end if;
    return;
  end if;

  -- New check-in: the code must be right.
  select count(*) into v_tries from private.check_in_attempts t
   where t.user_id = v_uid and t.session_id = p_session_id;
  if v_tries >= 10 then
    return query select 'locked'::text, null::text, null::timestamptz, 0;
    return;
  end if;

  v_window := private.code_window();
  if coalesce(btrim(p_code), '') not in (
       private.attendance_code(v_secret.code_seed, v_window),
       private.attendance_code(v_secret.code_seed, v_window - 1)) then
    insert into private.check_in_attempts (user_id, session_id) values (v_uid, p_session_id);
    return query select 'wrong_code'::text, null::text, null::timestamptz, 9 - v_tries;
    return;
  end if;

  insert into public.attendance (session_id, student_id, code_entered, accuracy_m, distance_m,
                                 location_status, error_code, device, browser)
  values (p_session_id, v_student, btrim(p_code), p_accuracy, v_dist,
          v_status, p_error_code::smallint, left(p_device, 80), left(p_browser, 80))
  returning * into v_existing;

  return query select 'checked_in'::text, v_status, v_existing.checked_in_at, null::integer;
end;
$$;

revoke all on function
  public.start_attendance(uuid, double precision, double precision, double precision),
  public.stop_attendance(uuid),
  public.attendance_code(uuid),
  public.check_in(uuid, text, double precision, double precision, double precision, integer, text, text)
from public, anon;
grant execute on function
  public.start_attendance(uuid, double precision, double precision, double precision),
  public.stop_attendance(uuid),
  public.attendance_code(uuid),
  public.check_in(uuid, text, double precision, double precision, double precision, integer, text, text)
to authenticated;

------------------------------------------------------------------------------
-- Live updates: students see attendance open and close; the instructor sees
-- check-ins arrive. Realtime applies each table's row-level security.
------------------------------------------------------------------------------
alter publication supabase_realtime add table public.class_sessions, public.attendance;
