// Attendance for the projector. Runs in the pop-out window (popOut, see
// present-window.js), or over the dashboard if the browser blocks pop-outs.
//   1. Reads the instructor's location (up to 10 seconds). That point is the
//      center of the check-in area, since the instructor is in the room.
//   2. Starts attendance and shows a 4-digit code that changes every 30
//      seconds, with how many students have checked in. Never shows names.
// "Close attendance" ends check-in. Presenting a question from the dashboard
// replaces the code and leaves check-in open for latecomers; "Show code" on
// the dashboard brings it back.
import { supabase, el } from './common.js';
import { fullscreenButton } from './pop-out.js';
import { readLocation, formatDistance } from './location.js';

const LOCATION_ERRORS = {
  1: 'Your browser isn\'t allowed to use your location. Click the icon at the left of the address bar, set Location to Allow, then try again.',
  2: 'Your computer couldn\'t find its location. Make sure Wi-Fi is on, and that Location Services is on for your browser (System Settings > Privacy & Security > Location Services).',
  3: 'Finding your location took too long. Make sure Wi-Fi is on, then try again.',
};

export function takeAttendance({ course, classSession, alreadyOpen = false, popOut = false, onExit }) {
  let exited = false;
  const sessionId = classSession.id;
  const state = {
    phase: alreadyOpen ? 'code' : 'locating', // locating | nolocation | code
    errorCode: null,
    area: null,       // { accuracy, radius } or { none: true }
    code: null,
    deadline: 0,      // performance.now() when the code changes
    count: 0,
    signedIn: null,
    busy: false,
  };
  let codeTimer = null;
  let countTimer = null;
  let tick = null;
  let refs = {};

  const overlay = el('div', { class: 'presenter attendance-screen', role: 'dialog', 'aria-label': 'Attendance' });
  document.body.append(overlay);
  document.body.classList.add('presenting');
  if (!popOut) document.documentElement.requestFullscreen?.().catch(() => {});

  // ----------------------------------------------------------------- data
  async function locateAndStart() {
    state.phase = 'locating';
    render();
    const reading = await readLocation({ maxMs: 10000, goodEnoughM: 30 });
    if (exited) return;
    if (reading.errorCode) {
      state.phase = 'nolocation';
      state.errorCode = reading.errorCode;
      render();
      return;
    }
    await start(reading);
  }

  async function start(reading) {
    state.busy = true;
    render();
    const { error } = await supabase.rpc('start_attendance', {
      p_session_id: sessionId,
      p_lat: reading?.lat ?? null, p_lng: reading?.lng ?? null, p_accuracy: reading?.accuracy ?? null,
    });
    state.busy = false;
    if (exited) return;
    if (error) { alert(error.message); exit(); return; }
    state.phase = 'code';
    await loadArea();
    nextCode();
  }

  async function loadArea() {
    const { data } = await supabase.from('session_secrets')
      .select('center_lat, center_accuracy_m, radius_m').eq('session_id', sessionId).maybeSingle();
    state.area = data?.center_lat != null
      ? { accuracy: data.center_accuracy_m, radius: data.radius_m ?? course.geofence_radius_m ?? 200 }
      : { none: true };
    render();
  }

  async function nextCode() {
    clearTimeout(codeTimer);
    if (exited) return;
    const { data, error } = await supabase.rpc('attendance_code', { p_session_id: sessionId });
    if (exited) return;
    const row = data?.[0];
    if (error || !row) {
      codeTimer = setTimeout(nextCode, 3000);
      return;
    }
    state.code = row.code;
    state.deadline = performance.now() + row.seconds_left * 1000;
    codeTimer = setTimeout(nextCode, row.seconds_left * 1000 + 300);
    render();
  }

  // Attendance can also be closed from the dashboard: take the code down.
  async function checkStillOpen() {
    if (exited || state.phase !== 'code' || state.busy) return;
    const { data, error } = await supabase.from('class_sessions')
      .select('attendance_opens_at, attendance_closes_at').eq('id', sessionId).maybeSingle();
    if (exited || error || state.phase !== 'code') return;
    if (!data?.attendance_opens_at || data.attendance_closes_at) exit();
  }

  async function loadCount() {
    const { count } = await supabase.from('attendance').select('id', { count: 'exact', head: true }).eq('session_id', sessionId);
    if (exited || count === null || count === undefined) return;
    state.count = count;
    if (refs.count) {
      refs.count.textContent = String(count);
      refs.fill.style.width = `${state.signedIn ? Math.min(100, (count / state.signedIn) * 100) : 0}%`;
    } else render();
  }
  const countSoon = () => { clearTimeout(countTimer); countTimer = setTimeout(loadCount, 400); };

  const channel = supabase.channel(`attendance-${sessionId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance', filter: `session_id=eq.${sessionId}` }, countSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'class_sessions', filter: `id=eq.${sessionId}` }, checkStillOpen)
    .subscribe((status) => { if (status === 'SUBSCRIBED') countSoon(); });
  const poll = setInterval(() => { loadCount(); checkStillOpen(); }, 5000); // in case a live update is missed

  supabase.from('roster').select('id', { count: 'exact', head: true })
    .eq('course_id', course.id).not('auth_user_id', 'is', null)
    .then(({ count }) => { state.signedIn = count ?? null; render(); });

  // Countdown: update the bar without redrawing the screen.
  tick = setInterval(() => {
    if (!refs.countdown || !state.code) return;
    const left = Math.max(0, (state.deadline - performance.now()) / 1000);
    refs.countdown.style.width = `${(left / 30) * 100}%`;
    refs.seconds.textContent = `New code in ${Math.ceil(left)} s`;
  }, 200);

  // ------------------------------------------------------------- actions
  async function closeAttendance() {
    state.busy = true;
    render();
    const { error } = await supabase.rpc('stop_attendance', { p_session_id: sessionId });
    state.busy = false;
    if (error) { alert(error.message); render(); return; }
    exit();
  }

  // Takes the code off the screen; doesn't close attendance. The pop-out
  // stays full screen, since something else may be shown next.
  function stop() {
    if (exited) return;
    exited = true;
    clearTimeout(codeTimer);
    clearTimeout(countTimer);
    clearInterval(poll);
    clearInterval(tick);
    supabase.removeChannel(channel);
    document.removeEventListener('keydown', onKey);
    if (!popOut && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    overlay.remove();
    document.body.classList.remove('presenting');
  }

  function exit(reason) { // 'close': the × button
    if (exited) return;
    stop();
    onExit?.(reason);
  }

  function onKey(event) {
    if (event.key === 'Escape' && !popOut && !document.fullscreenElement) exit();
  }
  document.addEventListener('keydown', onKey);

  // -------------------------------------------------------------- drawing
  function render() {
    if (exited) return;
    refs = {};
    const top = el('div', { class: 'p-top' },
      el('span', { class: 'p-count-label' }, 'Attendance'),
      fullscreenButton({ popOut }),
      el('button', {
        type: 'button', class: 'p-icon', title: popOut ? 'Close this window (attendance stays open)' : state.phase === 'code' ? 'Go back and keep attendance open (Esc)' : 'Cancel (Esc)',
        'aria-label': 'Go back', onClick: () => exit('close'),
      }, '×'));

    if (state.phase === 'locating') {
      overlay.replaceChildren(top, el('div', { class: 'a-center' },
        el('div', { class: 'a-pulse', 'aria-hidden': 'true' }),
        el('h1', { class: 'a-title' }, state.busy ? 'Starting attendance…' : 'Finding your location…'),
        el('p', { class: 'a-note' }, 'Your location becomes the center of the check-in area. This takes up to 10 seconds.')));
      return;
    }

    if (state.phase === 'nolocation') {
      overlay.replaceChildren(top, el('div', { class: 'a-center' },
        el('h1', { class: 'a-title' }, 'We couldn\'t get your location'),
        el('p', { class: 'a-note' }, LOCATION_ERRORS[state.errorCode] ?? LOCATION_ERRORS[3]),
        el('p', { class: 'a-note' }, 'You can also start without it: the code still works, but every check-in will be flagged for you to review.'),
        el('div', { class: 'p-start-actions' },
          el('button', { type: 'button', disabled: state.busy, onClick: locateAndStart }, 'Try again'),
          el('button', { type: 'button', class: 'secondary', disabled: state.busy, onClick: () => start(null) }, 'Start without location'))));
      return;
    }

    const digits = (state.code ?? '····').split('');
    refs.countdown = el('div', { class: 'a-countdown-fill' });
    refs.seconds = el('span', { class: 'a-seconds' }, state.code ? '' : 'Getting the code…');
    refs.count = el('strong', {}, String(state.count));
    refs.fill = el('div', { class: 'p-fill', style: `width:${state.signedIn ? Math.min(100, (state.count / state.signedIn) * 100) : 0}%` });

    const area = state.area;
    const areaNote = !area ? ''
      : area.none ? 'No location for this class: every check-in will be flagged for review.'
      : `Check-in area: ${formatDistance(area.radius)} around you (your location ±${formatDistance(area.accuracy ?? 0)})`;

    overlay.replaceChildren(
      top,
      el('div', { class: 'a-center' },
        el('p', { class: 'a-instructions' }, 'Go to ', el('strong', {}, 'poll.ravilla.org'), ' and type this code'),
        el('div', { class: 'a-code', 'aria-label': `Code ${state.code ?? ''}`, 'aria-live': 'polite' },
          digits.map((d) => el('span', {}, d))),
        el('div', { class: 'a-countdown' }, refs.countdown),
        refs.seconds),
      el('div', { class: 'p-bottom' },
        el('div', { class: 'p-progress' },
          el('span', { class: 'p-answered' }, refs.count, state.signedIn ? ` / ${state.signedIn} checked in` : ' checked in'),
          el('div', { class: 'p-track' }, refs.fill)),
        el('div', { class: 'p-controls' },
          el('button', { type: 'button', disabled: state.busy, onClick: closeAttendance }, 'Close attendance'),
          popOut ? null : el('button', { type: 'button', class: 'secondary', onClick: () => exit('close') }, 'Keep open & go back'),
          el('span', { class: `a-area${area?.none ? ' warn' : ''}` }, areaNote))));
  }

  render();
  if (alreadyOpen) { loadArea(); nextCode(); } else locateAndStart();
  return { stop };
}
