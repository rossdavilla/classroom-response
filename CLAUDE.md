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
  - `link_my_roster`, `start_attendance`, `stop_attendance`, `attendance_code`, `check_in`, `record_setup_check`, `start_exam_recording`, `log_exam_gap`, `finish_exam_recording`, `exam_progress` are security definer functions signed-in users can call: intended, each checks who is calling.
  - "Multiple permissive policies": each table has one instructor policy and one student policy. Negligible at 120 students.
- Once real student data is in the project, install Docker and test locally instead.

## Web pages

- Plain HTML + JavaScript modules in `web/`, no build step. supabase-js loads from esm.sh. Settings in `web/js/config.js` (URL + publishable key only).
- `web/index.html`: student page (email code sign-in, then `link_my_roster()`; asks for a student ID if no automatic match).
- `web/instructor.html`: instructor dashboard, laid out like Top Hat's course page (Ross's reference screenshots are in `Reference Images/`, kept out of git because they show real students). `instructor.js` is the shell: sign-in (only accounts in `public.instructors` get past it), a course picker, and four tabs (`#content`, `#gradebook`, `#students`, `#exams`):
  - `instructor-content.js`: class days as folders with their questions (left), and the selected class day or question (right): present, results, points, correct answer, and every student's answer with a score box.
  - `instructor-gradebook.js`: one row per student, a column per class day (expand to see its questions), class average, click a score to change it, Spreadsheet download, Export for Canvas.
  - `instructor-students.js`: roster, Canvas import, who has signed in, unlink, course settings (name, term, allowed email domains), new course form.
  - `instructor-exams.js`: exam camera (see below).
- `web/js/canvas-csv.js`: reads a Canvas gradebook export; skips "Points Possible" and "Student, Test".
- Preview locally: `python3 -m http.server 8765 --bind 127.0.0.1 --directory web` (also in `.claude/launch.json` as "web"), then open http://127.0.0.1:8765/.
- `test-data/fake-canvas-gradebook.csv`: made-up students for testing (includes a row with SIS Login ID `rossdavilla`, so Ross can link as a student in a test course that allows gmail.com).
- Build DOM with the `el()` helper, never `innerHTML`, so roster names can't inject HTML.

## Roster linking (step 2)

`public.link_my_roster(p_student_id)` links the signed-in user to unclaimed roster rows in courses whose `email_domains` include the user's email domain, when the SIS Login ID equals the email or its username, or the typed student ID equals the SIS User ID. One row per course per user; claimed rows are never reassigned (instructor can unlink); 5 wrong IDs per hour per user, logged in `private.link_attempts`.

## Polls (step 3)

- Instructor: the Content tab. Class days (`class_sessions`, one per course per date, optional `title`) can be set up ahead of time; students see a question only once it's started. Opening a question closes any other open question in that session. Live updates come from a Realtime subscription to `questions` and `responses`.
- Student: `web/js/student.js` is the app shell: sign-in, roster linking, then **Classroom** and **Gradebook** tabs (bottom tab bar) for one course at a time (chips switch courses). `student-classroom.js` shows the open question (any type) and the questions closed today; it keeps each open question's card in place so a live refresh never wipes what a student is typing. `student-gradebook.js` lists every opened question by class day with the student's answer, participation (answered/asked) and correct answers (closed multiple choice with a key). The shell refreshes the visible tab on Realtime `questions` changes (random 0.15–1.35 s delay to spread a full lecture's requests), when the page becomes visible, and every 20 s as a safety net.
- Projector window: "Present" and "Take attendance" open `web/present.html` (`present-window.js`) in a pop-out, so the dashboard stays on the instructor's own screen. One window is reused, with a "Ready" screen in between. `pop-out.js` links the two windows over a BroadcastChannel. While the pop-out is full screen, only send it messages: reloading it, `focus()` or `window.open()` on it drops it out of full screen. If the browser blocks pop-ups, the same screens open over the dashboard (`popOut: false`). Headless Chrome can't go full screen, so test that in a visible one.
- Presenting: `web/js/presenter.js`, opened by "Present" on a question. A question not yet started shows a Start screen ("Start question" / "Skip"). Stages along the bottom: Open (only the number answered shows, out of students who have signed in), Closed, Responses (SVG bar chart; toggle percentages/counts; optional "Show correct answer"). ‹ › or arrow keys move between the session's questions; × closes the window (Esc only leaves full screen). Never shows names. Ross's model was Top Hat's Open → Closed → Responses flow, but the look is Monocle's own.
- Database: `questions` and `responses` are in the `supabase_realtime` publication; trigger `private.validate_response()` rejects letters beyond a question's options.

## Question types

- `multiple_choice` (letters A–J; optional key in `answer_keys`), `word_answer` (1–60 characters, trimmed; results grouped case-insensitively as a ranked list or word cloud), `discussion` (1–1000 characters; projector shows replies newest first as "Student"), `click_target` (`questions.image_path` + `max_clicks` 1–5; answer is JSON `[[x,y],...]` with 0–1 fractions; results as a heat map), `file_upload` (answer is the file's path).
- `private.validate_response()` checks every answer by type, including that a file path is in the student's own folder.
- Shared helpers (type names, icons, word grouping, word cloud, heat map, signed links) are in `web/js/questions.js`.
- Storage: two private buckets. `question-images/<course_id>/…` (instructor uploads, enrolled students read; 10 MB, images only) and `submissions/<question_id>/<roster_id>/…` (a student uploads only into their own folder while the question is open and reads only their own files; the course's instructor reads and deletes; 20 MB, photos and PDFs). Files are always opened through short-lived signed links. Photos are shrunk on the phone to 2000 px before upload to save storage.
- Uploaded files are never shown on the projector; the instructor page lists them with names.

## Points

- Each question has `participation_points` (for answering; default 0.5) and `correctness_points` (added for a correct answer; default 0.5). Only multiple choice (key letter in `answer_keys`) and word answer (accepted answers, one per line, compared case-insensitively) can have a correct answer; other types earn participation points only.
- `score_overrides` holds a score the instructor typed for one student on one question; it replaces the calculated score. Students read only their own; tests in `supabase/tests/points.test.sql`.
- Scores are calculated in the browser (`scoreFor`, `maxPoints` in `questions.js`) by the instructor's Gradebook and the student's Gradebook tab, so changing a question's points updates everyone at once. A question counts once it's closed.
- Only in-class points are stored (FERPA approval). Never add exam or other grades.

## Canvas export (step 5)

- Gradebook › "Export for Canvas" (`instructor-gradebook.js`): Ross picks **one class day**; the file has one column of that day's raw points (closed questions only, no answer = 0) plus a "Points Possible" row. Each day is its own Canvas assignment. No attendance column (Ross's decision).
- The column name is `class_sessions.canvas_column`: null until the day is first exported, then saved (default from `defaultColumn`, e.g. "Jan 22: Attraction", fixed format), and becomes `Name (assignment id)` once linked. `linkDays` links exported days from a Canvas export's headers: automatically on roster import (Students tab) or by choosing the file in the export panel. Days never exported aren't matched by name. Only header names are read from those files, never grades.
- Canvas doesn't update an existing assignment's points possible from the file; the panel says so.
- CSV writing (`csvCell`, `downloadCsvFile`) and header parsing (`assignmentColumns`, `columnName`, `columnId`, `matchSavedColumn`) live in `canvas-csv.js`.

## Attendance (step 7)

- Decided by Ross (Dec 15, 2026): rotating code + location; a right code with an unconfirmed location still counts as present but is flagged; attendance earns **no points** (shown as days present).
- The check-in area is centered on the **instructor's** location, read when they start attendance (never a fixed room). Radius is `courses.geofence_radius_m` (default 200, in Course settings), copied to `session_secrets.radius_m` at each start.
- Open = `class_sessions.attendance_opens_at` set and `attendance_closes_at` null. Start/stop/code go through `start_attendance`, `stop_attendance`, `attendance_code`; students use `check_in` (all security definer). 4-digit code, 30-second windows, current and previous code accepted; 10 wrong codes per class day locks that student (`private.check_in_attempts`).
- Verified when `distance - student accuracy - instructor accuracy (max 150 m) <= radius`; a reading less precise than 1 km never verifies. `location_status`: `verified`, `unverified` (outside or too imprecise), `failed` (no location), `manual` (marked by the instructor).
- `check_in` never stores a student's coordinates, only distance and accuracy (`attendance.lat/lng` stay empty). Keep it that way.
- Web: `attendance-screen.js` (projector code), `attendanceCard` in `instructor-content.js` (who checked in, mark present/absent), `attendanceCard` in `student-classroom.js` (check-in), `location.js` (best reading in up to 10 s, device detection, fix-it steps, shared with the setup check).

## Setup check (step 6)

- Decided by Ross (Dec 16, 2026): students test their phone's location once, anywhere (at home in week one). **passed** = accurate to 100 m; **weak** = to 1 km, still a pass with a Wi-Fi tip; **failed** = in-app browser, denied, unavailable, timed out, or less precise than 1 km. Passing is **not** required to check in; the Classroom tab shows a reminder card until a pass.
- `setup_checks`: one row per attempt, per login (not per course: one pass covers every course). Written only by `record_setup_check()` (security definer; decides the result; needs a roster link; 30 tests an hour). No coordinates are sent or stored, only accuracy. Students read their own rows; instructors read rows of students on their rosters (`private.instructs_user`). Tests in `supabase/tests/setup_check.test.sql`.
- Web: `setup-check.js` (screen, reminder, `latestPass`), opened from the reminder, the Account panel, or `#setup`. `web/setup/index.html` sends poll.ravilla.org/setup to `/#setup`. Students tab: "Setup check" column (latest pass, else latest try), a "Setup check not passed" filter, and a count.

## Exam camera

- Replaces Respondus Monitor (Ross's request, Dec 29, 2026). Students open poll.ravilla.org/exam on a phone propped beside them; it takes still photos (no video or sound) at random 10–30 s intervals. It doesn't lock the computer's browser.
- **Not approved for real students yet.** The FERPA approval covers participation and attendance only; exam photos need their own campus approval (storage, retention, accommodations, students without a smartphone). Nothing is collected unless an exam is opened in the Exams tab. Don't add a room scan.
- Database: `exams` (`is_open`; times stamped by trigger), `exam_recordings` (one per student per exam), `exam_gaps` (interruptions the phone noticed; add-only). Private bucket `exam-photos/<exam_id>/<roster_id>/<ms>.jpg` (JPEG, 1 MB): students can only add, to their own folder, while recording, until 15 minutes after the exam closes. The instructor reads and deletes. An exam with photos can't be deleted until its photos are. Tests in `supabase/tests/exam_camera.test.sql`.
- Student page: `web/exam/index.html`, `exam-camera.js`, `css/exam.css`. Photos are saved in IndexedDB first, then sent one at a time and removed from the phone. "Monitoring on" must only show while new frames arrive and photos save: a frozen, muted, lost or repeated picture is an interruption, and the page keeps retrying. It checks every 30 s whether the exam was closed.
- Instructor: Exams tab flags students with no photos for 90 s, and lists both reported interruptions and holes over 60 s the phone gave no reason for. "Received" times are the server's.
- Storage: the Free plan's 1 GB is shared with everything else in the project; delete an exam's photos once they're no longer needed.

## Look

- Palette, type and component rules: `docs/style-guide.md` (Pinterest Palette 2026, led by Cool Blue + Jade with Plum Noir text and buttons). CSS variables at the top of `web/css/style.css`.
- Illustrations: `web/img/*.png` (560 px, shrunk), made with ChatGPT using `docs/image-prompts.md`; full-size originals in `design/illustrations/` (not in git). `illustration(name)` in `common.js` hides an image that's missing. Logo: `web/img/monocle.svg`.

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
