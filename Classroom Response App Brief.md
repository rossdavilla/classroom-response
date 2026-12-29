# Classroom Response App: Project Brief

**Name:** the app is called **Monocle** (a nod to Top Hat), decided December 14, 2026. A visual look to match the name comes later.

This brief summarizes a planning conversation (December 2026) about building a Top Hat Classroom replacement as a web app with Claude Code. It records the decisions made so far, the proposed architecture, and the open questions. Hand it to Claude Code as the starting context for the project.

## Who and why

- Instructor: Dr. Ross Avilla, teaching large lecture courses (80 to 120 students each) at UC Merced, CSU Stanislaus and Modesto Junior College, all on Canvas.
- Goal: duplicate the Top Hat features he actually uses (live polling, location-based attendance, and easy grade export to Canvas) at little or no cost to students.
- Students currently pay for Top Hat. Retail pricing at the time of planning was roughly $24 to $35 per student per term, so across about 300 students a term the savings are roughly $7,000 to $10,000 (less for students who need Top Hat for another course anyway).
- A previous attempt at location-based attendance (a ChatGPT-built website, around mid 2025) failed about 30% of students even with location turned on. Avoiding a repeat of that is a top priority.

## Decisions so far

1. **Web app, not a native app.** Students open it in their phone's browser from a QR code on the slide. Native apps would cost $99/year (Apple) plus $25 (Google), roughly double the build effort, and add nothing, since browsers can already read location.
2. **Built with Claude Code.**
3. **Backend: Supabase** (Postgres database, Auth, Realtime).
   - Free tier: 200 concurrent realtime connections, enough for one 120-student lecture.
   - Pro tier: $25/month, 500 concurrent realtime connections. Free projects pause after about a week of inactivity, so Pro is worth paying for during the term.
   - Firebase was ruled out: its free tier caps simultaneous connections at 100 and the cap can't be raised.
4. **Canvas integration by CSV export/import**, not LTI 1.3. LTI would need a Canvas admin to create a developer key at each of three campuses, with security and FERPA review each time. CSV import needs no admin approval.
5. **Attendance = rotating code + geofence**, with location used as a check Ross reviews. Location alone never decides whether a student was present.
6. **Front end on GitHub Pages** at a subdomain of ravilla.org (for example `poll.ravilla.org`). See Hosting below.
7. **Login codes sent through a sending-only email service** on a subdomain of ravilla.org. See Hosting below.

## Hosting

Decided December 2026. Nothing needs to be purchased until the pilot term starts.

| Piece | Service | Cost | When |
|---|---|---|---|
| Domain | ravilla.org (already owned) | $0 extra | Now |
| Front end | GitHub Pages | $0 | Now |
| Backend | Supabase Free, then Pro | $0, then $25/month | Upgrade to Pro when the pilot starts |
| Login-code email | Resend (or Amazon SES) | $0, or $20 for one busy month | Before student login is built |

### Front end

- The app is static files (HTML, JavaScript, CSS) with no server of its own, so GitHub Pages is enough. Netlify or Vercel would add nothing.
- Browsers only share location with HTTPS sites. GitHub Pages provides HTTPS, including on a custom domain.
- Serve it at a short subdomain such as `poll.ravilla.org`: add a CNAME record in Squarespace DNS pointing to `rossdavilla.github.io`, and set the custom domain in the repo's Pages settings.
- Instructor-only pages (presenter view, controls, export) go on the `ignore` list of the rossdavilla.github.io directory, not on a public card.

### Backend (Supabase)

- **Build on the Free tier.** No real student data is involved during development, and a paused project can be restored from the dashboard.
- **Upgrade to Pro ($25/month) when real students start using it.** Reasons:
  - Free projects pause after about a week of inactivity, which could happen over a break right before a lecture.
  - Pro includes daily backups; Free has none. Grades come from this data.
  - Pro has a spend cap on by default, so there are no surprise charges.
- Class size is not the reason to upgrade. A 120-student lecture fits under the 200 concurrent realtime connections on Free. (Supabase's own pages disagree on whether Pro allows 200 or 500; either covers one lecture.)
- **Project:** "rossdavilla's Project", region East US (North Virginia, us-east-1), Free plan. (West US was intended, but the project was created in East US; the region can't be changed, and the extra delay from California is a few hundredths of a second.) Code lives in `~/GitHub/classroom-response` (local git repo, not yet on GitHub), which is linked to this project.
  - Publishable key (safe in browser code; RLS protects the data): `sb_publishable_3GZegnhhi5A-Ut4v3DSIcA_Bq9V3NkI`
  - Project URL: `https://fbhsnqvyavyeknnytasa.supabase.co` (project ref `fbhsnqvyavyeknnytasa`)
  - The original secret key was exposed in a chat and was deleted and replaced in December 2026.
  - The secret key is deliberately **not** stored here. It bypasses all security, the app's pages never use it, and this brief may be copied into the app's repo. Keep it in a password manager only.
- **Project settings chosen at creation (Data access):** Data API on; "Grant API access to new tables automatically" off; "Enable RLS on new tables automatically" on. Because automatic grants are off, the schema migrations must include explicit `GRANT` statements for each table the app reads or writes. Tables or columns students shouldn't see (such as the rotating-code seed) get no grant.
- **Use one project for all three campuses.** Pro's $25 includes compute for one project; each extra project adds about $10/month.
- Pro can be downgraded to Free over the summer.
- FERPA: settled (see Authentication and privacy), so Pro can be bought whenever the pilot starts.

### Login-code email

- Supabase's built-in email sender is for testing only: about 2 emails per hour, and reportedly only to members of the project team. Sending one-time codes to students needs a custom SMTP service.
- Volume is small: one email per student in week one (logins persist all term), plus a few when students change phones. About 300 emails a term.
- **Send from a subdomain** such as `noreply@login.ravilla.org`. The service supplies 3 or 4 DNS records (SPF/DKIM) to add in Squarespace with Add Record. These keep the codes out of campus spam filters, and using a subdomain keeps them separate from the domain's existing records.
- **Resend:** free for 100 emails/day and 3,000/month. If more than about 100 students sign in on the same day in week one, pay for Pro ($20) for that month and then drop back to free. **Amazon SES** costs pennies but takes more setup.
- In Supabase, enter the SMTP settings under Authentication, then raise the email rate limit (Authentication > Rate Limits) so a full lecture can request codes at once. Turn off link tracking in the email service, since it can break auth links.
- Before term, test that codes arrive at a real student address at each campus (UC Merced, CSU Stanislaus, MJC).
- **Set up December 14, 2026:** Supabase custom SMTP is on, sending as "Dr. Avilla's Class" <noreply@login.ravilla.org> through `smtp.resend.com`, port 465, username `resend`, password = a Resend API key with sending access only (stored in Ross's password manager). A test invitation reached Ross's Gmail inbox, not spam. That test left an invited (unconfirmed) user for Ross's Gmail in Supabase Auth.
- Google Workspace isn't needed. It would cost about $84/year for an inbox the app doesn't use.

### ravilla.org DNS (as of December 2026)

- Registered through Squarespace, which took over Google Domains' customers.
- **MX records:** the old GoDaddy MX records (`smtp.secureserver.net`, `mailstore1.secureserver.net`) pointed to an email plan that lapsed years ago. In December 2026 Ross chose to remove them and set up Squarespace's free email forwarding: `inbox@ravilla.org` forwards to his Gmail. (Only listed aliases forward; Squarespace allows up to 100.) MX records handle incoming mail only and have nothing to do with sending login codes.
- Other existing records, to leave alone:
  - **CNAME** `4445gmzvrweo` → `googlehosted.com`: a Google ownership check.
  - **CNAME** `ftp` → `ravilla.org`: left over from old web hosting.
- **Added December 14, 2026 for Resend** (all verified): TXT `resend._domainkey.login`, CNAME `rsend.login` → `rsend.forge.rmta.net`, CNAME `send.login` → `send.forge.rmta.net`. Resend domain `login.ravilla.org`, region North Virginia (us-east-1), click and open tracking off.
- **Added December 14, 2026 for the front end:** CNAME `poll` → `rossdavilla.github.io`. The site is published from the public repo `rossdavilla/classroom-response` (only its `web/` folder) to https://poll.ravilla.org.

## Estimated costs

- Self-built (this plan): about $225 to $320/year. That's Supabase Pro at $25/month for the 9 to 12 months it's kept on, plus $0 to $20 a term for email. Plus Ross's time to build and maintain it.
- For comparison, hiring developers for an MVP of about 400 hours runs about $20,000 (offshore freelance) to $80,000 (North American agency), plus about 20%/year in maintenance.

## Architecture

### Data model (Supabase Postgres)

| Table | Key fields |
|---|---|
| `courses` | id, name, campus, term, geofence center (lat/lng), geofence radius |
| `roster` | id, course_id, canvas_user_id, sis_user_id, sis_login_id, name, section, auth_user_id (linked on first login) |
| `sessions` | id, course_id, date, attendance window open/close, current rotating code seed |
| `questions` | id, session_id, prompt, type, options, correct answer (nullable), is_open, opened_at, closed_at |
| `responses` | id, question_id, student_id, answer, submitted_at. **Unique on (question_id, student_id)** so a student can't vote twice |
| `attendance` | id, session_id, student_id, checked_in_at, code_entered, lat, lng, accuracy_m, location_status (verified / unverified / failed), error_code, device, browser |

- At the start of each term, fill `roster` from a Canvas gradebook CSV export. It already has Student, ID (Canvas user ID), SIS User ID, SIS Login ID and Section. Storing Canvas identifiers from the start is what makes the export simple later.

### Authentication and privacy

- Use Supabase Auth so the app never stores passwords. The preferred method is a one-time code emailed to the student's campus address, so there's no password to forget. This requires a custom SMTP sending service (see Hosting > Login-code email).
- On first login, link the auth account to the student's roster row, either by matching the email to the SIS Login ID or by having the student enter their student ID once.
- Sessions persist on the phone for the whole term.
- **Row-level security (RLS) on every table is required.** The public API key built into the web app can't be hidden, so the database itself must enforce these rules:
  - Students can read and write only their own rows.
  - Only the instructor account can read everyone's rows.
  - Responses are rejected unless the question is open (enforced in the database, so students can't get around it by editing the page).
- The service-role key must never go into browser code.
- Store the minimum data: IDs, names, responses, attendance. Store no other grades.
- **FERPA: approved (December 2026).** Ross emailed UC Merced, CSU Stanislaus and MJC; all three are fine with it, because the app records only in-class participation and attendance, not overall course grades. Keep it that way: store no other grades.
- **Exam camera photos are not covered by that approval.** The exam camera (added December 29, 2026) needs its own approval from each campus before real students use it.

### Student view

- Shows only the currently open question and the student's own answer.
- Check-in screen for attendance (see below).

### Presenter view (projector)

- A separate page Ross opens on the projector.
- Subscribes to `responses` for the current question through Supabase Realtime and redraws a live bar chart as votes come in.
- **Charts must be SVG**, not canvas-based libraries like Chart.js, so they stay sharp when projected or zoomed.
- Shows totals only, never names.
- Has a button to hide the results until Ross reveals them.
- Has controls to open and close questions and to show the rotating attendance code.

### Canvas export

- Scores are calculated in the database, for example:
  - Participation = share of polls answered
  - Correctness = share answered correctly
  - Attendance = share of sessions checked in
- An export button writes a CSV with Canvas's standard columns (Student, ID, SIS User ID, SIS Login ID, Section) plus the score columns.
- Use **one running column per category** (for example, "Poll Participation"), not a new column for every class day, which would clutter the gradebook.
- On the first import, Canvas creates the assignment and adds its ID in parentheses to the column header, for example `Poll Participation (123456)`. The app should store that exact header and reuse it on every later export, so each upload updates the same assignment instead of creating a new one.
- Known Canvas limit: in courses with multiple grading periods, a CSV upload can't create new assignments. Create the assignment in Canvas first, then import into it.

## Attendance design

### Why the last attempt failed and how to fix it

1. **Radius too tight.** Indoors, a phone's location estimate is often off by 50 to 150 m. Don't treat the reported point as exact. The browser returns an `accuracy` value (in meters) with each reading. Pass the check if the student's accuracy circle overlaps the geofence, and use a generous radius, especially in concrete or steel buildings. The check can't tell which floor a student is on.
2. **Single fast reading.** The first indoor fix is often the worst one. Use `watchPosition` for about 10 to 15 seconds, keep the most accurate reading, and set a long timeout.
3. **Hidden settings.** On iPhones, the Safari Websites location permission must be on and Precise Location must be enabled. In-app browsers (Instagram, Snapchat, the Canvas app) often block location entirely.

### Fallback and review

- If the location check fails but the student entered the current rotating code, record them as present with an **unverified** flag.
- Ross reviews unverified check-ins weekly. A student who is flagged every week is a pattern worth checking, while a single flag is most likely a bad signal.
- The rotating code (changes every 30 seconds on the projector) does most of the anti-cheating work. Location is a second barrier against students texting the code to friends outside the room.

### Diagnostic pilot

- Run the first one or two weeks in diagnostic mode with no grade consequences.
- Log each check-in's error code, reported accuracy, distance from the geofence, device and browser.
- Use that data to set the radius for each lecture hall before attendance counts toward grades.

## Location troubleshooting built into the app

The app should diagnose location problems itself and show device-specific fix instructions, since in-person troubleshooting doesn't scale in large lectures.

### What the app can detect

1. **Device and browser** from the user agent: iPhone Safari, Chrome on iPhone, Android Chrome, Samsung Internet, desktop, and in-app browsers (Instagram, Snapchat and Facebook identify themselves). If an in-app browser is detected, tell the student to open the link in Safari or Chrome before asking for location.
2. **Permission state** via `navigator.permissions.query({ name: 'geolocation' })`: granted, denied, or prompt.
3. **Failure type** from the geolocation error code:
   - `1` PERMISSION_DENIED. On iPhone this usually means system Location Services is off or Safari Websites is set to Never.
   - `2` POSITION_UNAVAILABLE. On Android this usually means device location is off or the Chrome app lacks location permission.
   - `3` TIMEOUT.
4. **Precise Location off:** the phone still returns a position, but the reported accuracy is very coarse (around a mile or more). Treat accuracy above a set threshold as "Turn on Precise Location" and show those steps.

### Fix instructions to show (with a screenshot per case and a "Test again" button)

- **iPhone, Safari site permission denied:** tap "aA" in the address bar > Website Settings > Location > Allow.
- **iPhone, system level:** Settings > Privacy & Security > Location Services > On. Then scroll to Safari Websites > While Using the App, and turn on Precise Location.
- **iPhone, Chrome:** Settings > Privacy & Security > Location Services > Chrome > While Using the App, Precise Location on.
- **Android, Chrome site permission:** tap the icon left of the address > Permissions > Location > Allow.
- **Android, system level:** Settings > Location > On (with precise location on), and Settings > Apps > Chrome > Permissions > Location > Allow.
- **In-app browser:** tap the menu (three dots) > Open in Safari/Chrome.

Limit: a web page can't open the phone's Settings app for the student, so the guide has to be clear written steps.

### "Check my setup" page

- Students run it once at home during week one.
- It walks through every check above, shows the fix for anything that fails, and records the result.
- Before attendance counts, Ross gets a list of who still can't pass.
- The in-class check-in uses the same diagnostics, so a student whose settings changed later sees the right fix on their own screen.

## Suggested build order

1. Supabase project setup, schema, and RLS policies (with tests showing a student can't read another student's rows). **Done December 14, 2026:** schema pushed to the hosted project; 38 tests pass (`scripts/test-remote.sh`).
2. Roster import from a Canvas gradebook CSV, plus student login and roster linking. **Built and tested December 14, 2026** (Ross signed in on the instructor page, created a test course allowing gmail.com, imported `test-data/fake-canvas-gradebook.csv`, and was matched automatically on the student page; then signed in on his iPhone in Safari at https://poll.ravilla.org; still untested in the browser: the type-your-student-ID path, though the database tests cover it): linking function with 12 passing tests; student page (`web/index.html`) and instructor page (`web/instructor.html`); Ross's Gmail is on the instructor list. Supabase email setup: login-code wording in the Magic Link and Confirm signup templates (code also in the subject line); rate limits raised to 150 emails/hour, 600 token refreshes, 300 code checks and 300 sign-in requests per 5 minutes per IP (a lecture hall on campus Wi-Fi shares one IP). Linking works both ways: automatically when the SIS Login ID matches the email username, otherwise by typing the student ID once. Each course lists the student email domains allowed to link.
3. Instructor controls and student view for polls. **Built and tested December 14, 2026** (Ross ran questions between his Mac and iPhone several times: fast and simple): class sessions by date, multiple-choice questions (up to 10 choices, optional correct answer), open/close/reopen/delete, only one open question per session, live answer counts on the instructor page; students see the open question appear on its own, answer, change their answer until it closes, and then see the correct answer. 9 more database tests.
4. Presenter view with a live SVG bar chart. **Built and tested December 14, 2026:** full-screen presenting mode on the instructor page, following the Open → Closed → Responses flow Ross uses in Top Hat: while open, only the number answered shows; Responses reveals an SVG bar chart in percentages or counts, with an optional correct-answer highlight. It's an overlay on the instructor page rather than a separate projector page.
   - **Added December 14, 2026 (Ross's request, after Top Hat's reference screens):** a Monocle look (style guide in `docs/style-guide.md`, Pinterest 2026 palette led by Cool Blue + Jade, six etched-ink illustrations made with ChatGPT), four more question types (word answer with word cloud, discussion, click on target with heat map, file upload), a Start screen in the presenter, and a student app with Classroom and Gradebook tabs. Tested by Ross: "everything is working great."
   - **Added December 14, 2026 (Ross's second round):** word-cloud words each get their own color; Present reopens a question that was already asked, Responses closes it (except discussion, whose replies show live while open). The instructor page became a Top Hat-style dashboard with Content, Gradebook and Students tabs, and every question now has participation and correctness points, with scores the instructor can change per student (`score_overrides`, 11 more database tests). The Gradebook's Download CSV is a plain spreadsheet; the Canvas-ready export with a reused assignment header is still step 5. Waiting on Ross's test.
5. Score calculation and Canvas CSV export (including reuse of the assignment header). **Built December 16, 2026** (8 database tests; waiting on Ross's test with a real Canvas course). Decided by Ross: **one class day per upload**, each day its own Canvas assignment named after the day ("Jan 22: Attraction"), in **raw points**, with 0 for students who didn't answer and no attendance column. (A first version exported one running total for the whole course; Ross changed it the same day.) Scores are calculated in the browser like the rest of the Gradebook. Gradebook › "Export for Canvas": pick a class day (only days with closed questions are listed); the file has Student, ID, SIS User ID, SIS Login ID, Section, the day's column, and a Points Possible row, so Canvas fills in the points when it creates the assignment. The column name is saved on the class day (`class_sessions.canvas_column`) at its first export, so renaming the day later doesn't break the link. Once Canvas has created the assignments, their IDs (`Jan 22: Attraction (123456)`) are picked up from a Canvas gradebook export: automatically for every exported day when the roster is imported again, or by choosing the file in the export panel, where a day can also be pointed at an assignment made in Canvas first (needed for courses with grading periods). Only that file's column names are read, never its grades. Canvas doesn't change an existing assignment's points possible from the file, so if a day's points change after an upload, Ross updates them in Canvas. The old Download CSV stays as "Spreadsheet", with points for each class day, for Ross's own records.
6. "Check my setup" page with device detection and fix guides. **Built December 16, 2026** (17 database tests; waiting on Ross's test with real phones). Decided by Ross: it lives in the student app (a reminder card on Classroom until the student passes, a link in Account, and the short address poll.ravilla.org/setup for a slide or Canvas announcement); a reading accurate to 100 m passes, up to 1 km is a "weak signal" pass with a tip to turn on Wi-Fi, anything else fails with the device-specific fix; passing isn't required to check in; written fix steps for now (screenshots later if the pilot shows students need them). Every attempt is logged (result, problem, accuracy, permission state, device, browser; never coordinates) for the diagnostic pilot. The Students tab shows each student's result, a "Setup check not passed" filter, and how many have passed.
7. Attendance: rotating code, geofence check with accuracy overlap, unverified fallback, diagnostic logging. **Built December 15, 2026, ahead of steps 5 and 6** (27 database tests; tested by Ross December 15, 2026: "It works!"). The check-in area is centered on Ross's own location each time he starts attendance, 200 m by default, instead of a fixed spot per room. A student passes if their accuracy circle touches the area. A right code with an unconfirmed location counts as present but is flagged. Attendance earns no points; the Gradebook shows days present. The check-in screen already shows the location fix-it steps planned for step 6. Students' coordinates aren't stored, only distance and accuracy. Questions and attendance now open in a pop-out window for the projector (Ross's request), which stays full screen while he works in the dashboard on his own screen. New questions now default to 0.5 + 0.5 points.
8. Diagnostic pilot in one course, then adjust each room's radius.

## Open questions

- Which email domains to allow for sign-in at each campus (entered per course on the instructor page). Settled: at all three campuses the Canvas export's SIS Login ID is the part of the student's email before the @, so students are matched automatically; typing a student ID is only a fallback.
- Question types beyond multiple choice (word cloud, numeric, free response).
- Whether one deployment serves all three campuses or each campus gets its own. Cost favors one: each extra Supabase project adds about $10/month.