-- Build step 3: live polls.
--
-- * Questions and responses are added to Supabase Realtime, so:
--     - students' phones hear when a question opens or closes;
--     - the instructor page (and the projector view in step 4) hears new answers.
--   Realtime checks row-level security for each listener, so a student only
--   hears about opened questions in their own courses, and only instructors
--   hear about responses.
-- * Multiple-choice answers are stored as the option letter ("A", "B", ...).
--   A trigger rejects letters beyond the question's options, so a student
--   can't store junk by calling the API directly.

alter publication supabase_realtime add table public.questions, public.responses;

create function private.validate_response()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_type    text;
  v_options int;
begin
  select q.type, jsonb_array_length(q.options)
    into v_type, v_options
  from public.questions q
  where q.id = new.question_id;

  if v_type = 'multiple_choice' then
    if new.answer !~ '^[A-Z]$' or (ascii(new.answer) - ascii('A')) >= v_options then
      raise exception 'Answer must be one of the question''s options'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger responses_validate
  before insert or update on public.responses
  for each row execute function private.validate_response();

revoke all on function private.validate_response() from public;
