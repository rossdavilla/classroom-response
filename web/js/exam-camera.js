// Exam camera (poll.ravilla.org/exam). A phone propped beside the student takes
// still photos of their workspace while they take an exam on their computer.
//
// Each photo is saved on the phone (IndexedDB) the moment it's taken, then sent
// to the private "exam-photos" bucket and removed from the phone. A crash, a
// reload or lost internet loses nothing. The page says "Monitoring on" only
// while new pictures are really arriving from the camera and being saved.
import { supabase, el, showMessage, renderLogin, signOut, brand } from './common.js';

const CONFIG = {
  secondsBetweenPhotos: [10, 30], // a random wait in this range, so timing can't be predicted
  photoWidth: 960,                // pixels on the longer side
  jpegQuality: 0.6,               // 0 to 1; lower means smaller files
  secondsUntilLost: 4,            // no new picture for this long counts as an interruption
  secondsBetweenRetries: 3,
  secondsBetweenExamChecks: 30,   // has the instructor closed the exam?
};
const GRACE_MS = 15 * 60 * 1000;  // photos are accepted this long after closing (see the migration)

const $ = (id) => document.getElementById(id);
const app = $('app');
const video = $('video');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const time = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const span = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------
// Saved on the phone. "photos" holds what hasn't been sent yet; "exam" holds
// one record per login: the exam in progress and its interruptions.
// ---------------------------------------------------------------------------
let db = null;
function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('monocle-exam', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('photos', { autoIncrement: true }).createIndex('owner', 'owner');
      r.result.createObjectStore('exam');
    };
    r.onsuccess = () => { r.result.onclose = () => { db = null; }; resolve(r.result); };
    r.onerror = () => reject(r.error);
  });
}
// iPhones sometimes drop the connection while the page is in the background,
// so a failed step is tried once more with a new one.
async function store(mode, work, again = true) {
  try {
    db ??= await openDb();
    return await new Promise((resolve, reject) => {
      const t = db.transaction(['photos', 'exam'], mode);
      const request = work(t.objectStore('photos'), t.objectStore('exam'));
      t.oncomplete = () => resolve(request?.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } catch (e) {
    db = null;
    if (again) return store(mode, work, false);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let user = null;
let phase = 'home';       // home | aim | starting | run | ending | done
let chosen = null;        // the exam picked on the first screen
// { id, title, studentId, offset, facing, startedAt, endedAt, lastGood, gaps, gapsSent, count, closedByInstructor }
let exam = null;
let facing = 'user';
let waiting = 0;          // photos not sent yet
let awaySince = 0;        // when the current interruption began; 0 = none
let reason = '';          // left | frozen | camera | storage | closed
let retryAt = 0, mustReopen = false, recovering = false;
let note = '';

const owner = () => `${user.id}/${exam.id}`;
const saveExam = () => {
  const record = { ...exam, awaySince, reason };
  return store('readwrite', (p, e) => { e.put(record, user.id); });
};
const countWaiting = async () => {
  const key = owner();
  waiting = await store('readonly', (p) => p.index('owner').count(key));
};

// The words on screen always come from the state above, so the page can't say
// "Monitoring on" while something is wrong.
function show() {
  const bad = !!awaySince;
  $('status').textContent = phase === 'starting' ? 'Starting…'
    : bad ? (reason === 'storage' ? 'Can\'t save photos. Free up space on this phone.'
      : reason === 'frozen' ? 'Picture frozen or covered. Restarting…' : 'Camera stopped. Restarting…')
    : phase === 'run' ? 'Monitoring on' : note || 'Camera check';
  $('live').classList.toggle('stopped', bad);
  $('start').disabled = phase !== 'aim' || bad || recovering;
  $('flip').disabled = phase !== 'aim' || recovering;
  $('restart').hidden = !bad || phase !== 'run';
  if (exam) {
    $('count').textContent = `${plural(exam.count, 'photo')} taken.`
      + (sendFailed && waiting ? ` ${waiting} will send when your internet is back.` : '');
  }
}

function lose(why, since = Date.now()) {
  if (awaySince) return;
  awaySince = since; reason = why; retryAt = 0;
  if (phase === 'run') saveExam().catch(() => {});
  show();
}
function closeGap(to = Date.now()) {
  if (awaySince && exam) exam.gaps.push({ from: awaySince, to, reason });
  awaySince = 0; reason = '';
}

// ---------------------------------------------------------------------------
// Sending. One photo at a time, oldest first; a photo leaves the phone only
// once the server has it.
// ---------------------------------------------------------------------------
let sending = false, sendAt = 0, sendFailed = false, examCheckedAt = 0;

async function send() {
  if (sending || !exam || !user || Date.now() < sendAt || !['run', 'ending', 'done'].includes(phase)) return;
  sending = true;
  const current = exam, key = owner(), iso = (t) => new Date(t + current.offset).toISOString();
  try {
    for (;;) {
      const cursor = await store('readonly', (p) => p.index('owner').openCursor(IDBKeyRange.only(key)));
      if (!cursor) break;
      const { value: photo, primaryKey } = cursor;
      const { error } = await supabase.storage.from('exam-photos').upload(
        `${current.id}/${current.studentId}/${Math.round(photo.at + current.offset)}.jpg`,
        new Blob([photo.data], { type: 'image/jpeg' }), { contentType: 'image/jpeg', upsert: false });
      // "Already exists" means an earlier try arrived but its answer got lost.
      if (error && !/exists|duplicate/i.test(error.message)) throw error;
      await store('readwrite', (p) => { p.delete(primaryKey); });
      waiting = Math.max(0, waiting - 1);
      sendFailed = false; show(); drawDone();
    }
    while (current.gapsSent < current.gaps.length) {
      const g = current.gaps[current.gapsSent];
      const { error } = await supabase.rpc('log_exam_gap', { p_exam_id: current.id, p_from: iso(g.from), p_to: iso(g.to), p_reason: g.reason });
      if (error) throw error;
      current.gapsSent += 1;
      await saveExam();
    }
    if (phase === 'done' && !current.sent && !waiting) {
      const { error } = await supabase.rpc('finish_exam_recording', { p_exam_id: current.id });
      if (error) throw error;
      current.sent = true;
      await store('readwrite', (p, e) => { e.delete(user.id); });
    }
    sendFailed = false;
  } catch {
    sendFailed = true;
    sendAt = Date.now() + 5000;
    if (phase === 'done' && await examState() === 'expired') await giveUp();
  }
  sending = false; show(); drawDone();
}

// open | closed | expired (too late to send) | unknown (no internet)
async function examState() {
  const { data, error } = await supabase.from('exams').select('is_open, closed_at').eq('id', exam.id).maybeSingle();
  if (error) return 'unknown';
  if (!data) return 'expired';
  if (data.is_open) return 'open';
  return Date.now() + exam.offset - Date.parse(data.closed_at) > GRACE_MS ? 'expired' : 'closed';
}
async function giveUp() {
  const key = owner();
  exam.notSent = waiting; exam.sent = true; waiting = 0;
  await store('readwrite', (p, e) => {
    p.index('owner').openCursor(IDBKeyRange.only(key)).onsuccess = (ev) => { const c = ev.target.result; if (c) { c.delete(); c.continue(); } };
    e.delete(user.id);
  }).catch(() => {});
}
async function checkExam() {
  examCheckedAt = Date.now();
  const state = await examState();
  if (phase === 'run' && (state === 'closed' || state === 'expired')) { exam.closedByInstructor = true; finish(); }
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
let stream = null, gen = 0, frames = 0, lastFrame = 0, lastTime = -1, badSince = 0;

function stopCamera() { gen++; stream?.getTracks().forEach((t) => t.stop()); stream = null; }

// Counts pictures as they really arrive from the camera.
function sawFrame() { frames++; lastFrame = Date.now(); }
function watchFrames(g) {
  if (!video.requestVideoFrameCallback) return; // older browsers: see tick()
  video.requestVideoFrameCallback(() => { if (g !== gen) return; sawFrame(); watchFrames(g); });
}
async function newFrame(ms) {
  const before = frames, until = Date.now() + ms;
  while (Date.now() < until) {
    if (!video.requestVideoFrameCallback && video.currentTime !== lastTime) { lastTime = video.currentTime; sawFrame(); }
    if (frames > before) return true;
    await sleep(50);
  }
  return false;
}
const trackFine = () => { const t = stream?.getVideoTracks()[0]; return !!t && t.readyState === 'live' && !t.muted; };
const usable = () => trackFine() && video.videoWidth > 0 && Date.now() - lastFrame < 2000;

// Resolves only once a picture has arrived.
async function openCamera() {
  stopCamera();
  const g = gen;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
  const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } } });
  if (g !== gen) { s.getTracks().forEach((t) => t.stop()); throw new Error('replaced'); }
  stream = s;
  video.srcObject = s;
  video.classList.toggle('mirror', facing === 'user');
  watchFrames(g);
  s.getVideoTracks()[0].onended = () => { if (g === gen && (phase === 'run' || phase === 'aim')) lose('camera'); };
  video.play().catch(() => {});
  if (!await newFrame(8000)) throw new Error('no picture');
  badSince = 0;
}

function explain(e) {
  if (e.name === 'NotAllowedError') return 'The camera is blocked. Allow camera access for this site in your browser settings, then try again.';
  if (e.name === 'NotFoundError') return 'No camera was found on this device.';
  if (e.message === 'unsupported') return 'The camera isn\'t available here. Open poll.ravilla.org/exam in Safari or Chrome.';
  if (e.message === 'storage') return 'This browser can\'t save photos. Turn off private browsing, then try again.';
  return 'The camera couldn\'t start. Close other apps that use the camera, then try again.';
}

let lock = null, lockTried = 0;
async function keepAwake() {
  if (document.hidden || (lock && !lock.released) || Date.now() - lockTried < 10000) return;
  lockTried = Date.now();
  try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; }
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------
let busy = false, nextPhoto = 0, previous = null, previousAt = 0;

// A live camera never gives two photos that match in every pixel (there is
// always some noise), so a perfect match means the picture is stuck.
function sameAsPrevious(pixels) {
  if (previous?.length !== pixels.length) return false;
  for (let i = 0; i < pixels.length; i++) if (pixels[i] !== previous[i]) return false;
  return true;
}

// True only if a new, changed picture was taken and saved.
async function takePhoto() {
  if (busy || !usable()) return false;
  busy = true;
  try {
    const scale = Math.min(1, CONFIG.photoWidth / Math.max(video.videoWidth, video.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(video.videoWidth * scale); c.height = Math.round(video.videoHeight * scale);
    const g = c.getContext('2d', { willReadFrequently: true }), now = Date.now();
    g.drawImage(video, 0, 0, c.width, c.height);
    const pixels = new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer);
    if (sameAsPrevious(pixels)) { mustReopen = true; lose('frozen', previousAt); return false; }
    const blob = await new Promise((r) => { c.toBlob(r, 'image/jpeg', CONFIG.jpegQuality); });
    try {
      if (!blob) throw new Error('no photo');
      const photo = { owner: owner(), at: now, data: await blob.arrayBuffer() };
      await store('readwrite', (p) => { p.add(photo); });
    } catch { lose('storage', exam.lastGood); return false; }
    previous = pixels; previousAt = now;
    exam.count += 1; exam.lastGood = now; waiting += 1;
    const [min, max] = CONFIG.secondsBetweenPhotos;
    nextPhoto = now + (min + Math.random() * (max - min)) * 1000;
    show(); send();
    return true;
  } finally { busy = false; }
}

// ---------------------------------------------------------------------------
// Watching and recovering
// ---------------------------------------------------------------------------
let savedAt = 0, lastTick = 0, ticker = 0;
function tick() {
  const now = Date.now(), slept = now - lastTick;
  lastTick = now;
  if (!video.requestVideoFrameCallback && video.currentTime !== lastTime) { lastTime = video.currentTime; sawFrame(); }
  if (phase !== 'aim' && phase !== 'run') return;
  if (phase === 'run') {
    $('clock').textContent = span(now - exam.startedAt);
    send();
    if (now - examCheckedAt > CONFIG.secondsBetweenExamChecks * 1000) checkExam();
  }
  keepAwake();
  if (!awaySince && !recovering) {
    const limit = CONFIG.secondsUntilLost * 1000;
    badSince = trackFine() ? 0 : badSince || now;
    if (slept > limit && !document.hidden) lose('left', now - slept); // the phone paused this page
    else if (now - lastFrame > limit) lose(trackFine() ? 'frozen' : 'camera', lastFrame);
    else if (badSince && now - badSince > limit) lose('camera', badSince);
  }
  if (awaySince) { if (now >= retryAt) recover(); return; }
  if (phase !== 'run') return;
  if (now >= nextPhoto) takePhoto();
  if (now - savedAt > 5000 && usable()) { savedAt = now; exam.lastGood = now; saveExam().catch(() => lose('storage')); }
}

// Keeps trying until the camera is back. An interruption during the exam ends
// only when a new photo has been saved.
async function recover() {
  if (recovering || !awaySince || document.hidden) return;
  recovering = true; show();
  const during = phase;
  try {
    video.play().catch(() => {});
    if (mustReopen || !await newFrame(1500) || !usable()) await openCamera();
    mustReopen = false;
    if (during === 'run' && !await takePhoto()) throw new Error('no photo');
    if (document.hidden || phase !== during || !usable()) throw new Error('stopped again');
    closeGap();
    if (during === 'run') saveExam().catch(() => {});
  } catch {
    mustReopen = true;
    retryAt = Date.now() + CONFIG.secondsBetweenRetries * 1000;
  }
  recovering = false; show();
}

document.addEventListener('visibilitychange', () => {
  if (phase !== 'aim' && phase !== 'run') return;
  if (document.hidden) lose('left');
  else { lastTick = Date.now(); retryAt = 0; recover(); }
});
window.addEventListener('beforeunload', (e) => {
  if (phase === 'run' || (phase === 'done' && !exam?.sent)) e.preventDefault();
});
window.addEventListener('online', () => { sendAt = 0; send(); });
setInterval(() => { if (phase === 'done') send(); }, 1000);

// ---------------------------------------------------------------------------
// Camera screen
// ---------------------------------------------------------------------------
function goLive() {
  app.hidden = true; $('live').hidden = false;
  $('aim').hidden = phase !== 'aim'; $('run').hidden = phase === 'aim'; $('sure').hidden = true;
  clearInterval(ticker); lastTick = Date.now(); ticker = setInterval(tick, 500);
  show();
}
function leaveLive() { clearInterval(ticker); stopCamera(); $('live').hidden = true; app.hidden = false; }

async function turnOnCamera(message) {
  try {
    await store('readonly', (p, e) => e.get(user.id)).catch(() => { throw new Error('storage'); });
    navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear waiting photos
    $('live').hidden = false;                       // the video must be showing for pictures to count
    await openCamera();
    return true;
  } catch (e) {
    leaveLive();
    showMessage(message, explain(e), 'error');
    return false;
  }
}

$('flip').onclick = async () => {
  if (phase !== 'aim' || recovering) return;
  recovering = true; note = 'Switching camera…'; show();
  const before = facing;
  facing = before === 'user' ? 'environment' : 'user';
  try { await openCamera(); note = ''; awaySince = 0; } catch {
    facing = before;
    try { await openCamera(); note = 'That camera couldn\'t start. Using the first one.'; awaySince = 0; } catch { note = ''; mustReopen = true; lose('camera'); }
  }
  recovering = false; show();
};

// Tells the server this student is recording. Also run after a reload, since
// it undoes an accidental Finish.
async function register(id) {
  const before = Date.now();
  const { data, error } = await supabase.rpc('start_exam_recording', { p_exam_id: id });
  if (error || !data?.length) throw error ?? new Error('not open');
  return { studentId: data[0].student_id, offset: Date.parse(data[0].server_now) - (before + Date.now()) / 2 };
}

$('start').onclick = async () => {
  if (phase !== 'aim' || awaySince || recovering) return;
  phase = 'starting'; note = ''; show();
  try {
    const server = await register(chosen.id);
    const now = Date.now();
    exam = { id: chosen.id, title: chosen.title, ...server, facing, startedAt: now, endedAt: 0, lastGood: now, gaps: [], gapsSent: 0, count: 0 };
    previous = null; sendFailed = false; sendAt = 0;
    await saveExam(); await countWaiting();
  } catch (e) {
    phase = 'aim'; exam = null;
    note = /isn't open/.test(e?.message) ? 'This exam isn\'t open.' : 'Couldn\'t start. Check your internet and try again.';
    show(); return;
  }
  const now = Date.now(), ok = await takePhoto();
  phase = 'run'; examCheckedAt = now;
  if (document.hidden) lose('left', now); else if (!ok) lose('camera', now);
  goLive(); send();
};
$('restart').onclick = () => { retryAt = 0; mustReopen = true; recover(); };
$('finish').onclick = () => { $('run').hidden = true; $('sure').hidden = false; };
$('back').onclick = () => { $('sure').hidden = true; $('run').hidden = false; };
$('really').onclick = () => finish();

async function finish() {
  if (phase !== 'run') return;
  phase = 'ending';
  for (let i = 0; busy && i < 60; i++) await sleep(50);
  if (!awaySince) await takePhoto();
  closeGap();
  exam.endedAt = Date.now();
  lock?.release().catch(() => {}); lock = null;
  await saveExam().catch(() => {});
  leaveLive();
  phase = 'done'; drawDone(); send();
}

// ---------------------------------------------------------------------------
// Other screens
// ---------------------------------------------------------------------------
const card = (...children) => app.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'login-brand' }, brand()), ...children));
const signedInBar = () => el('p', { class: 'small signed-in' }, 'Signed in as ', el('strong', {}, user.email), ' · ',
  el('button', { type: 'button', class: 'link', onClick: signOut }, 'Sign out'));

function drawDone() {
  if (phase !== 'done') return;
  const why = exam.closedByInstructor ? 'Your instructor closed the exam, so the camera is off.' : 'The camera is off.';
  if (exam.sent) {
    card(el('h1', {}, 'Finished'), el('p', {}, why),
      exam.notSent
        ? el('p', { class: 'message error' }, `${plural(exam.notSent, 'photo')} couldn't be sent before the exam's cutoff. Let your instructor know.`)
        : el('p', { class: 'message ok' }, 'All your photos were sent. You can close this page.'));
    return;
  }
  card(el('h1', {}, 'Almost done'), el('p', {}, why),
    el('p', { class: 'message info', role: 'status' }, waiting ? `Sending ${plural(waiting, 'photo')}… Keep this page open.` : 'Finishing… Keep this page open.'),
    sendFailed ? el('p', { class: 'message error' }, 'Photos aren\'t getting through. Check your internet connection. They\'re safe on this phone, and this page keeps trying.') : null);
}

// Back after a crash or reload, mid-exam.
function returnScreen() {
  const message = el('div');
  const go = el('button', { type: 'button', async onClick() {
    go.disabled = true; message.replaceChildren();
    try { Object.assign(exam, await register(exam.id)); } catch { /* no internet: keep recording, photos send later */ }
    if (await turnOnCamera(message)) {
      phase = 'run'; previous = null; nextPhoto = 0; retryAt = 0; examCheckedAt = 0;
      goLive(); recover();
    }
    go.disabled = false;
  } }, 'Turn camera back on');
  card(el('h1', {}, 'Keep going'),
    el('p', {}, `Your camera for ${exam.title} stopped at ${time(awaySince)}. The photos taken so far are safe.`),
    el('p', {}, 'If you\'re still taking your exam, turn the camera back on now.'),
    go,
    el('button', { type: 'button', class: 'quiet', async onClick() {
      if (!confirm('End monitoring? Only do this if you have submitted your exam.')) return;
      closeGap(); exam.endedAt = Date.now();
      await saveExam().catch(() => {});
      phase = 'done'; drawDone(); send();
    } }, 'I already submitted my exam'),
    message);
}

function consentScreen(e, many) {
  const message = el('div');
  const agree = el('input', { type: 'checkbox', id: 'agree' });
  const button = el('button', { type: 'button', id: 'toCam', async onClick() {
    message.replaceChildren();
    if (!agree.checked) { showMessage(message, 'Check the box to continue.', 'error'); return; }
    button.disabled = true;
    if (await turnOnCamera(message)) { chosen = e; phase = 'aim'; awaySince = 0; note = ''; goLive(); }
    button.disabled = false;
  } }, 'Turn on camera');
  card(el('h1', {}, e.title), el('p', { class: 'muted' }, e.course),
    el('p', {}, 'Use this page on your phone while you take the exam on your computer.'),
    el('ul', { class: 'exam-points' },
      el('li', {}, 'It takes still photos of you and your workspace at random moments, a few times a minute, until you press Finish.'),
      el('li', {}, 'It doesn\'t record video or sound.'),
      el('li', {}, 'Photos go to a private folder that your instructor can open. Other students can\'t.'),
      el('li', {}, 'Put away anything private before you start, and ask others to stay out of view.')),
    el('label', { class: 'agree' }, agree, el('span', {}, 'I understand that photos of me and my workspace will be taken during this exam.')),
    button, message,
    many ? el('button', { type: 'button', class: 'quiet', onClick: home }, 'Choose a different exam') : null,
    signedInBar());
}

async function home() {
  phase = 'home';
  card(el('p', {}, 'Looking for your exam…'));
  const { data: links, error } = await supabase.rpc('link_my_roster');
  const again = el('button', { type: 'button', onClick: home }, 'Check again');
  if (error) { card(el('h1', {}, 'Something went wrong'), el('p', { class: 'message error' }, error.message), again, signedInBar()); return; }
  if (!links.length) {
    card(el('h1', {}, 'Find your class first'),
      el('p', {}, 'This account isn\'t on a class roster yet. Open Monocle, enter your student ID, then come back here.'),
      el('p', {}, el('a', { href: '/' }, 'Open Monocle')), again, signedInBar());
    return;
  }
  const { data: exams, error: e2 } = await supabase.from('exams').select('id, title, course_id')
    .in('course_id', links.map((l) => l.course_id)).eq('is_open', true).order('opened_at');
  if (e2) { card(el('h1', {}, 'Something went wrong'), el('p', { class: 'message error' }, e2.message), again, signedInBar()); return; }
  const list = exams.map((x) => ({ ...x, course: links.find((l) => l.course_id === x.course_id)?.course_name }));
  if (!list.length) {
    card(el('h1', {}, 'No exam is open'), el('p', {}, 'When your instructor opens the exam, press the button below.'), again, signedInBar());
  } else if (list.length === 1) consentScreen(list[0], false);
  else {
    card(el('h1', {}, 'Which exam?'),
      list.map((x) => el('button', { type: 'button', class: 'secondary', style: 'width:100%', onClick: () => consentScreen(x, true) }, `${x.title} (${x.course})`)),
      signedInBar());
  }
}

async function signedIn(session) {
  user = session.user;
  // An exam already in progress on this phone comes first, even without internet.
  const saved = await store('readonly', (p, e) => e.get(user.id)).catch(() => null);
  if (!saved) { home(); return; }
  exam = saved; facing = saved.facing;
  await countWaiting().catch(() => {});
  if (!saved.endedAt) {
    awaySince = saved.awaySince || saved.lastGood; reason = saved.awaySince ? saved.reason : 'closed';
    const state = await examState();
    if (state === 'open' || state === 'unknown') { returnScreen(); return; }
    closeGap(); exam.endedAt = Date.now(); exam.closedByInstructor = true;
    await saveExam().catch(() => {});
  }
  phase = 'done'; drawDone(); send();
}

const { data: { session } } = await supabase.auth.getSession();
if (session) signedIn(session);
else {
  renderLogin(app, {
    heading: 'Exam camera',
    intro: 'Sign in on your phone with your school email. We\'ll email you a code.',
    onSignedIn: signedIn,
  });
}
