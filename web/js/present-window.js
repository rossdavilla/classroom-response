// The projector window (present.html), opened by the dashboard's Present and
// Take attendance buttons (pop-out.js). Shows one thing at a time: a class
// day's questions, the attendance code, or a "ready" screen in between.
// It uses the dashboard's sign-in. Student names are never shown here.
import { supabase, el, setChildren, brand } from './common.js';
import { present } from './presenter.js';
import { takeAttendance } from './attendance-screen.js';
import { announceChange, fullscreenButton, listenToDashboard } from './pop-out.js';

const app = document.getElementById('app');
let active = null; // what's on screen now: { stop() }
let latest = 0;    // ignores a slow request when a newer one came in

function ready(message = null) {
  active?.stop();
  active = null;
  history.replaceState(null, '', location.pathname);
  setChildren(app, el('div', { class: 'presenter' },
    el('div', { class: 'p-top' }, el('span', { class: 'p-count-label' }, brand()), fullscreenButton({ popOut: true })),
    el('div', { class: 'a-center' },
      el('h1', { class: 'a-title' }, message ?? 'Ready'),
      el('p', { class: 'a-note' }, 'Click Present or Take attendance on your dashboard, and it shows here.'))));
}

function onExit(reason) {
  active = null;
  announceChange();
  ready();
  if (reason === 'close') window.close();
}

// resume: the window was reloaded, so put back what was there without
// reopening a closed question or starting attendance again.
async function show(query, { resume = false } = {}) {
  const turn = ++latest;
  const params = new URLSearchParams(query);
  const view = params.get('view');
  const sessionId = params.get('session');
  if (!view || !sessionId) { ready(); return; }

  const { data: { session: login } } = await supabase.auth.getSession();
  if (turn !== latest) return;
  if (!login) { ready('Sign in on your dashboard first'); return; }

  const { data: classSession } = await supabase.from('class_sessions')
    .select('id, course_id, session_date, title, attendance_opens_at, attendance_closes_at')
    .eq('id', sessionId).maybeSingle();
  const [{ data: course }, { data: questions }, { data: instructor }] = await Promise.all([
    supabase.from('courses').select('id, name, geofence_radius_m').eq('id', classSession?.course_id ?? sessionId).maybeSingle(),
    supabase.from('questions')
      .select('id, position, prompt, type, options, image_path, max_clicks, is_open, opened_at, closed_at')
      .eq('session_id', sessionId).order('position').order('created_at'),
    supabase.from('instructors').select('user_id').eq('user_id', login.user.id).maybeSingle(),
  ]);
  if (turn !== latest) return;
  if (!instructor) { ready('Only the instructor can present'); return; }
  if (!classSession || !course || !questions) { ready('Couldn\'t load that. Try again from your dashboard.'); return; }

  const attendanceOpen = !!classSession.attendance_opens_at && !classSession.attendance_closes_at;
  const index = questions.findIndex((q) => q.id === params.get('question'));
  if (view === 'attendance' ? resume && !attendanceOpen : index < 0) { ready(); return; }

  active?.stop();
  app.replaceChildren();
  params.set('resume', '1');
  history.replaceState(null, '', `?${params}`);
  active = view === 'attendance'
    ? takeAttendance({ course, classSession, alreadyOpen: attendanceOpen, popOut: true, onExit })
    : present({ course, classSession, questions, startIndex: index, popOut: true, resume, onExit });
}

listenToDashboard((query) => show(query));
show(location.search, { resume: new URLSearchParams(location.search).has('resume') });
