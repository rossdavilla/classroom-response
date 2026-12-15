-- Build step 2: link a student's login to their roster row(s).
--
-- A student signs in with a one-time code sent to their email, then the app
-- calls public.link_my_roster(). It links the signed-in user to every
-- unclaimed roster row where:
--   * the user's email domain is one of the course's allowed email_domains
--     (set by the instructor, e.g. {ucmerced.edu}); and
--   * either the roster's SIS Login ID equals the email or its username
--     (the part before the @), or the student typed their student ID and it
--     equals the roster's SIS User ID.
-- A user can be linked to at most one roster row per course, and a row that
-- someone already claimed is never reassigned (the instructor can clear it).
-- Wrong student IDs are limited to 5 per hour per user, so IDs can't be
-- guessed by trial and error.

alter table public.courses
  add column email_domains text[] not null default '{}';

comment on column public.courses.email_domains is
  'Student email domains allowed to link to this course''s roster, e.g. {ucmerced.edu}. Compared case-insensitively.';

-- Failed student-ID attempts (private schema: not reachable through the API).
create table private.link_attempts (
  id           bigint generated always as identity primary key,
  user_id      uuid not null,
  attempted_at timestamptz not null default now()
);
create index link_attempts_user_time_idx on private.link_attempts (user_id, attempted_at);
revoke all on table private.link_attempts from public, anon, authenticated;

create function public.link_my_roster(p_student_id text default null)
returns table (course_id uuid, course_name text, student_name text, section text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_local  text;
  v_domain text;
  v_id     text := nullif(btrim(p_student_id), '');
  v_linked int;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select lower(u.email) into v_email
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null;

  if v_email is null then
    raise exception 'Email address not confirmed' using errcode = '42501';
  end if;

  v_local  := split_part(v_email, '@', 1);
  v_domain := split_part(v_email, '@', 2);

  -- 1. Automatic match on SIS Login ID.
  update public.roster r
     set auth_user_id = v_uid, linked_at = now()
    from public.courses c
   where c.id = r.course_id
     and r.auth_user_id is null
     and v_domain in (select lower(d) from unnest(c.email_domains) d)
     and lower(btrim(r.sis_login_id)) in (v_local, v_email)
     and not exists (select 1 from public.roster m
                     where m.course_id = r.course_id and m.auth_user_id = v_uid);

  -- 2. Match on a student ID the student typed.
  if v_id is not null then
    if (select count(*) from private.link_attempts a
        where a.user_id = v_uid and a.attempted_at > now() - interval '1 hour') >= 5 then
      raise exception 'Too many tries. Wait an hour, or ask your instructor for help.'
        using errcode = 'P0001';
    end if;

    update public.roster r
       set auth_user_id = v_uid, linked_at = now()
      from public.courses c
     where c.id = r.course_id
       and r.auth_user_id is null
       and v_domain in (select lower(d) from unnest(c.email_domains) d)
       and btrim(r.sis_user_id) = v_id
       and not exists (select 1 from public.roster m
                       where m.course_id = r.course_id and m.auth_user_id = v_uid);
    get diagnostics v_linked = row_count;

    if v_linked = 0 then
      insert into private.link_attempts (user_id) values (v_uid);
    end if;
  end if;

  -- Every course this user is now linked to.
  return query
    select r.course_id, c.name, r.name, r.section
    from public.roster r
    join public.courses c on c.id = r.course_id
    where r.auth_user_id = v_uid
    order by c.name;
end;
$$;

revoke all on function public.link_my_roster(text) from public, anon;
grant execute on function public.link_my_roster(text) to authenticated;
