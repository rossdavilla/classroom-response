# Monocle (classroom response app)

Monocle is a free replacement for Top Hat Classroom (the name plays on Top Hat): live polls, attendance (rotating code + geofence), and Canvas CSV export. Full background, decisions and build order are in `Classroom Response App Brief.md`. Read it before starting a build step.

## Stack

- Front end: static files in `web/`, published by `.github/workflows/pages.yml` to GitHub Pages at https://poll.ravilla.org (repo `rossdavilla/classroom-response`, public).
- Backend: Supabase project "rossdavilla's Project", ref `fbhsnqvyavyeknnytasa` (`https://fbhsnqvyavyeknnytasa.supabase.co`), region East US (us-east-1). This folder is linked to it (`supabase link`).
- Database changes live in `supabase/migrations/`; database tests (pgTAP) in `supabase/tests/`.

## Working without Docker

Docker isn't installed, so there is no local Supabase stack. Work against the hosted project:

- Push migrations: `supabase db push --remote` (preview first with `--dry-run`).
- Run tests: `scripts/test-remote.sh` (add `--yes` to skip the prompt). `supabase test db` needs Docker and won't work. The script ends every test file with a deliberate error, so the transaction always rolls back and no test data is left behind.
- Read-only checks: `supabase db query --remote --read-only "..."`.
- Security/performance checks: `supabase db advisors --remote`. Known, accepted warnings:
  - `public.rls_auto_enable()` executable by anon/authenticated: Supabase's own event-trigger function behind "Enable RLS on new tables automatically". It returns `event_trigger`, so calling it directly just errors.
  - "Multiple permissive policies": each table has one instructor policy and one student policy. Negligible at 120 students.
- Once real student data is in the project, install Docker and test locally instead.

## Web pages

- Plain HTML + JavaScript modules in `web/`, no build step. supabase-js loads from esm.sh. Settings in `web/js/config.js` (URL + publishable key only).
- `web/index.html`: student page (email code sign-in, then `link_my_roster()`; asks for a student ID if no automatic match).
- `web/instructor.html`: instructor page (courses, allowed email domains, Canvas roster import, linked status, unlink). Only accounts in `public.instructors` get past sign-in.
- `web/js/canvas-csv.js`: reads a Canvas gradebook export; skips "Points Possible" and "Student, Test".
- Preview locally: `python3 -m http.server 8765 --bind 127.0.0.1 --directory web` (also in `.claude/launch.json` as "web"), then open http://127.0.0.1:8765/.
- `test-data/fake-canvas-gradebook.csv`: made-up students for testing (includes a row with SIS Login ID `rossdavilla`, so Ross can link as a student in a test course that allows gmail.com).
- Build DOM with the `el()` helper, never `innerHTML`, so roster names can't inject HTML.

## Roster linking (step 2)

`public.link_my_roster(p_student_id)` links the signed-in user to unclaimed roster rows in courses whose `email_domains` include the user's email domain, when the SIS Login ID equals the email or its username, or the typed student ID equals the SIS User ID. One row per course per user; claimed rows are never reassigned (instructor can unlink); 5 wrong IDs per hour per user, logged in `private.link_attempts`.

## Polls (step 3)

- Instructor: `web/js/polls-admin.js` (a "Polls" card on the instructor page). Sessions are per course per local date; questions are multiple choice with up to 10 options; opening one closes any other open question in that session. Live counts come from a Realtime subscription to `responses` (plus `questions` for the session).
- Student: `web/js/student-polls.js`. Shows open questions in the student's own courses (filtered to courses where they have a roster row), saves answers as option letters, and shows the last question closed today with the correct answer if there is one. Refreshes on Realtime `questions` changes (random 0.15–1.35 s delay to spread a full lecture's requests), when the page becomes visible, and every 20 s as a safety net.
- Presenting: `web/js/presenter.js`, a full-screen overlay opened by "Open & present" or "Present" on a question. Stages along the bottom: Open (only the number answered shows, out of students who have signed in), Closed, Responses (SVG bar chart; toggle percentages/counts; optional "Show correct answer"). ‹ › or arrow keys move between the session's questions; Esc or × exits. Never shows names. Ross's model was Top Hat's Open → Closed → Responses flow, but the look is Monocle's own.
- Database: `questions` and `responses` are in the `supabase_realtime` publication; trigger `private.validate_response()` rejects letters beyond a question's options.

## Notes for later steps

- Saving an answer: insert the response, then `update ... set answer` to change it. Don't use upsert: students may only update the `answer` column, and an upsert also writes `question_id` and `student_id`.

## Security rules (do not relax)

- Every table has row-level security (RLS) on.
- The hosted project does **not** grant API access to new tables automatically. Every new table needs `revoke all ... from anon, authenticated` followed by explicit grants, in the same migration. Grant `anon` nothing unless a feature truly needs it.
- Anything students must not see (rotating-code seeds, correct answers to open questions) goes in its own table with an instructor-only policy, not in a column of a table students can read. Column grants can't tell the instructor and students apart, since both use the `authenticated` role.
- Writes where the server must decide the outcome (attendance check-in, linking a login to a roster row) go through `security definer` functions, never direct inserts or updates by students.
- Helper functions used by policies live in the `private` schema, which the API doesn't expose.
- The publishable key (`sb_publishable_...`) is fine in browser code. The secret key (`sb_secret_...`) and the database password never go in code, commits or chat.
- Every new table or policy gets tests in `supabase/tests/` showing a student can't read or change another student's rows.

## Site directory

When pages go live, update `~/GitHub/rossdavilla.github.io/data/sites.json` (see the global CLAUDE.md). The student pages get a card; the presenter, instructor and export pages go on the `ignore` list.
