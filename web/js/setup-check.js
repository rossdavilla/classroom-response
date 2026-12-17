// "Check my setup" (build step 6): a student tests, once at home, that this
// phone can give the location attendance check-in needs, and gets the fix
// for anything that's wrong. Every test is recorded (record_setup_check
// decides the result; no coordinates are sent), so the instructor can see
// who still can't pass before attendance counts.
//   passed  location allowed, accurate to 100 m
//   weak    accurate to 1 km: a pass, with a tip to turn on Wi-Fi
//   failed  in-app browser, denied, no location, timed out, or less precise
//           than 1 km (Precise Location off)
import { supabase, el, setChildren, illustration } from './common.js';
import { detectDevice, readLocation, fixSteps, formatDistance } from './location.js';

export const SETUP_PASSES = ['passed', 'weak'];

// The student's latest passing test, or null.
export async function latestPass() {
  const { data } = await supabase.from('setup_checks').select('result, accuracy_m, device, browser, checked_at')
    .in('result', SETUP_PASSES).order('checked_at', { ascending: false }).limit(1);
  return data?.[0] ?? null;
}

async function permissionState() {
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' });
    return ['granted', 'denied', 'prompt'].includes(p?.state) ? p.state : null;
  } catch { return null; }
}

const shortDate = (ts) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// The reminder shown on the Classroom tab until a student passes.
export function setupReminder(onOpen) {
  return el('div', { class: 'card setup-reminder' },
    el('h2', {}, 'Check your phone\'s setup'),
    el('p', {}, 'Make sure attendance check-in will work on this phone. It takes about 15 seconds, and you can do it anywhere.'),
    el('button', { type: 'button', onClick: onOpen }, 'Check my setup'));
}

// The setup check screen. onDone(pass) is called when the student leaves;
// pass is their latest passing test (or null).
export function setupCheckView({ container, onDone }) {
  const info = detectDevice();
  let state = { kind: 'intro' }; // intro | testing | result | error
  let pass = null;
  let stopped = false;

  const fixBox = (problem) => {
    const fix = fixSteps(problem, info, { again: 'Go to poll.ravilla.org/setup there and run this test again.' });
    if (!fix) return null;
    return el('div', { class: 'fix-box' },
      el('strong', {}, fix.title),
      el('p', {}, fix.text),
      el('ol', {}, fix.steps.map((step) => el('li', {}, step))));
  };

  async function record(reading, permission) {
    const { data, error } = await supabase.rpc('record_setup_check', {
      p_accuracy: reading.accuracy ?? null,
      p_error_code: reading.errorCode ?? null,
      p_in_app: !!info.inApp,
      p_permission: permission,
      p_device: info.device,
      p_browser: info.browser,
    });
    if (error || !data?.[0]) throw error ?? new Error('No result');
    return data[0];
  }

  async function test() {
    state = { kind: 'testing' };
    draw();
    const permission = await permissionState();
    // In an app's built-in browser, don't ask for location: send them to a
    // real browser first.
    const reading = info.inApp ? {} : await readLocation();
    if (stopped) return;
    try {
      const row = await record(reading, permission);
      if (stopped) return;
      state = { kind: 'result', result: row.result, problem: row.problem, accuracy: reading.accuracy ?? null };
      if (row.result !== 'failed') pass = { result: row.result, checked_at: row.checked_at };
    } catch (error) {
      state = { kind: 'error', text: /too many/i.test(error?.message ?? '') ? error.message : 'Couldn\'t save your result. Check your internet connection and try again.' };
    }
    draw();
  }

  function draw() {
    const back = el('button', { type: 'button', class: state.kind === 'result' && state.result !== 'failed' ? '' : 'secondary', onClick: leave },
      'Back to Classroom');
    const device = el('p', { class: 'small setup-device' }, `This phone: ${info.device} · ${info.browser}`);
    let content;
    if (state.kind === 'intro') {
      content = [
        illustration('location-help', 'setup-art'),
        el('h1', { class: 'page-title' }, 'Check my setup'),
        el('p', {}, 'Attendance check-in uses your phone\'s location to confirm you\'re in the classroom. This test makes sure that works on this phone, and shows you how to fix it if not.'),
        el('p', {}, 'You can do it anywhere, like at home. Your phone will ask to use your location: tap ', el('strong', {}, 'Allow'), '.'),
        info.inApp ? fixBox('in_app') : null,
        el('button', { type: 'button', onClick: test }, info.inApp ? 'Test anyway' : 'Test my location'),
        device,
        el('p', { class: 'small' }, 'Only how precise your location is gets saved, never where you are.'),
      ];
    } else if (state.kind === 'testing') {
      content = [
        el('h1', { class: 'page-title' }, 'Testing…'),
        el('div', { class: 'setup-testing' }, el('div', { class: 'a-pulse', 'aria-hidden': 'true' }),
          el('p', { role: 'status' }, 'Finding your location. This can take up to 10 seconds.')),
        device,
      ];
    } else if (state.kind === 'error') {
      content = [
        el('h1', { class: 'page-title' }, 'Check my setup'),
        el('p', { class: 'message error', role: 'alert' }, state.text),
        el('button', { type: 'button', onClick: test }, 'Try again'),
        back,
      ];
    } else if (state.result === 'passed') {
      content = [
        el('h1', { class: 'page-title' }, 'You\'re all set ✓'),
        el('p', { class: 'message ok', role: 'status' },
          `Your phone found its location to within ${formatDistance(state.accuracy)}. Attendance check-in will work on this phone.`),
        el('p', {}, 'Check in with this same phone and browser in class.'),
        back, device,
      ];
    } else if (state.result === 'weak') {
      content = [
        el('h1', { class: 'page-title' }, 'Works, with a weak signal ✓'),
        el('p', { class: 'message ok', role: 'status' },
          `Your phone found its location, but only to within ${formatDistance(state.accuracy)}. That's enough to pass.`),
        el('div', { class: 'fix-box' },
          el('strong', {}, 'For a more precise location'),
          el('ol', {},
            el('li', {}, 'Turn on Wi-Fi. It helps your phone find its location, even if you don\'t join a network.'),
            el('li', {}, 'Make sure Precise Location is on for your browser.'))),
        el('button', { type: 'button', class: 'secondary', onClick: test }, 'Test again'),
        back, device,
      ];
    } else {
      content = [
        el('h1', { class: 'page-title' }, 'Not working yet'),
        el('p', { class: 'message error', role: 'alert' }, 'Attendance check-in couldn\'t confirm your location on this phone. Follow these steps, then test again.'),
        fixBox(state.problem),
        el('button', { type: 'button', onClick: test }, 'Try again'),
        back, device,
      ];
    }
    setChildren(container, el('div', { class: 'card setup-check' }, content));
  }

  function leave() {
    stopped = true;
    onDone(pass);
  }

  draw();
  return { stop() { stopped = true; } };
}
