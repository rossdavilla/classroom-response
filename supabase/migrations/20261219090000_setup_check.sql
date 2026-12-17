-- Build step 6: "Check my setup".
--
-- Students run a location test once at home in week one, so problems
-- (location off, Precise Location off, an in-app browser) are fixed before
-- attendance counts. Decided by Ross (Dec 16, 2026):
--   * passed: location allowed and accurate to 100 m;
--   * weak:   accurate to 1 km; still a pass, with a tip to turn on Wi-Fi;
--   * failed: in-app browser, permission denied, no location, timed out, or
--             less precise than 1 km (Precise Location off), which is also
--             the point where an attendance check-in can't verify.
-- Passing isn't required to check in; the student app reminds until a pass.
--
-- One row per attempt (a diagnostic log, like the brief's pilot plan), kept
-- per login rather than per course: it tests the phone, so one pass covers
-- every course the student is in. Each course's instructor can read the
-- attempts of students on their roster.
--
-- The server decides the result (record_setup_check, security definer);
-- students can't insert rows themselves. No coordinates are ever sent or
-- stored, only the reading's accuracy.

create table public.setup_checks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  checked_at  timestamptz not null default now(),
  result      text not null check (result in ('passed', 'weak', 'failed')),
  problem     text check (problem in ('in_app', 'denied', 'unavailable', 'timeout', 'imprecise')),
  accuracy_m  double precision check (accuracy_m >= 0),
  error_code  smallint check (error_code between 1 and 3),
  permission  text check (permission in ('granted', 'denied', 'prompt')),
  device      text check (length(device) <= 80),
  browser     text check (length(browser) <= 80)
);
create index setup_checks_user_time_idx on public.setup_checks (user_id, checked_at desc);

-- True if the signed-in user teaches a course with this login on its roster.
create function private.instructs_user(p_user_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.roster r
    join public.courses c on c.id = r.course_id
    where r.auth_user_id = p_user_id
      and c.instructor_id = (select auth.uid())
  );
$$;
revoke all on function private.instructs_user(uuid) from public, anon;
grant execute on function private.instructs_user(uuid) to authenticated;

alter table public.setup_checks enable row level security;

create policy "Students read their own setup checks"
  on public.setup_checks for select to authenticated
  using (user_id = (select auth.uid()));

create policy "Instructors read setup checks of students on their rosters"
  on public.setup_checks for select to authenticated
  using (private.instructs_user(user_id));

revoke all on table public.setup_checks from anon, authenticated;
grant select on public.setup_checks to authenticated;

------------------------------------------------------------------------------
-- Student: record one test
------------------------------------------------------------------------------
create function public.record_setup_check(p_accuracy double precision default null,
                                         p_error_code integer default null,
                                         p_in_app boolean default false,
                                         p_permission text default null,
                                         p_device text default null,
                                         p_browser text default null)
returns table (result text, problem text, checked_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := auth.uid();
  v_result  text;
  v_problem text;
  v_row     public.setup_checks%rowtype;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if not exists (select 1 from public.roster r where r.auth_user_id = v_uid) then
    raise exception 'You aren''t on a class roster yet' using errcode = '42501';
  end if;
  if (select count(*) from public.setup_checks s
       where s.user_id = v_uid and s.checked_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many tests in the last hour. Try again later.' using errcode = 'P0001';
  end if;

  -- Ignore values that make no sense rather than failing the test.
  if p_accuracy is not null and (p_accuracy < 0 or p_accuracy = 'NaN'::double precision) then
    p_accuracy := null;
  end if;
  if p_error_code is not null and p_error_code not between 1 and 3 then
    p_error_code := null;
  end if;
  if p_permission is not null and p_permission not in ('granted', 'denied', 'prompt') then
    p_permission := null;
  end if;

  if coalesce(p_in_app, false) then
    v_result := 'failed'; v_problem := 'in_app'; p_accuracy := null;
  elsif p_error_code = 1 then
    v_result := 'failed'; v_problem := 'denied';
  elsif p_error_code = 2 then
    v_result := 'failed'; v_problem := 'unavailable';
  elsif p_accuracy is null then
    v_result := 'failed'; v_problem := 'timeout';
  elsif p_accuracy > 1000 then
    v_result := 'failed'; v_problem := 'imprecise';
  elsif p_accuracy > 100 then
    v_result := 'weak';
  else
    v_result := 'passed';
  end if;

  insert into public.setup_checks (user_id, result, problem, accuracy_m, error_code, permission, device, browser)
  values (v_uid, v_result, v_problem, p_accuracy,
          case when v_problem is null then null else p_error_code::smallint end,
          p_permission, left(p_device, 80), left(p_browser, 80))
  returning * into v_row;

  return query select v_row.result, v_row.problem, v_row.checked_at;
end;
$$;

revoke all on function public.record_setup_check(double precision, integer, boolean, text, text, text) from public, anon;
grant execute on function public.record_setup_check(double precision, integer, boolean, text, text, text) to authenticated;
