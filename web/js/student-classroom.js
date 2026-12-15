// Student Classroom tab: attendance check-in when it's open, the question
// being presented now (any of the five types), and what already happened
// today with how you did.
import { supabase, el, setChildren, illustration } from './common.js';
import { LETTERS, TYPES, icon, signedUrl, parseClicks, isCorrect, hasCorrectAnswer } from './questions.js';
import { detectDevice, readLocation, problemFor, fixSteps } from './location.js';

const MAX_UPLOAD_SIDE = 2000; // photos are shrunk to this many pixels on the long side

export function classroomView({ course, container }) {
  let stopped = false;
  const attendanceArea = el('div');
  const openArea = el('div');
  const earlierArea = el('div');
  container.replaceChildren(attendanceArea, openArea, earlierArea);
  const attCards = new Map(); // session_id -> { node, update(row) }
  let attSignature = null;

  const myAnswers = new Map();   // question_id -> answer text
  const status = new Map();      // question_id -> { kind: 'saving'|'saved'|'error', text }
  const cards = new Map();       // question_id -> { node, update }
  let openSignature = null;

  async function refresh() {
    if (stopped) return;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [openRes, closedRes, attOpenRes, attTodayRes] = await Promise.all([
      supabase.from('questions')
        .select('id, prompt, type, options, image_path, max_clicks, opened_at, class_sessions!inner(course_id)')
        .eq('is_open', true).eq('class_sessions.course_id', course.id)
        .order('opened_at'),
      supabase.from('questions')
        .select('id, prompt, type, options, closed_at, class_sessions!inner(course_id)')
        .eq('is_open', false).eq('class_sessions.course_id', course.id)
        .gte('closed_at', startOfToday.toISOString())
        .order('closed_at', { ascending: false }),
      supabase.from('class_sessions').select('id')
        .eq('course_id', course.id).not('attendance_opens_at', 'is', null).is('attendance_closes_at', null),
      supabase.from('attendance').select('session_id, checked_in_at, location_status, accuracy_m, error_code')
        .eq('student_id', course.rosterId).gte('checked_in_at', startOfToday.toISOString()),
    ]);
    if (stopped) return;
    if (openRes.error || closedRes.error) {
      setChildren(openArea, el('p', { class: 'message error' }, (openRes.error || closedRes.error).message));
      return;
    }
    const open = openRes.data;
    const closed = closedRes.data;
    const attOpen = attOpenRes.data ?? [];
    const myCheckins = new Map((attTodayRes.data ?? []).map((a) => [a.session_id, a]));
    const missing = attOpen.filter((x) => !myCheckins.has(x.id)).map((x) => x.id);
    if (missing.length) {
      // Attendance left open since an earlier day.
      const { data } = await supabase.from('attendance').select('session_id, checked_in_at, location_status, accuracy_m, error_code')
        .eq('student_id', course.rosterId).in('session_id', missing);
      for (const a of data ?? []) myCheckins.set(a.session_id, a);
    }

    // Attendance cards: kept in place so a code being typed isn't wiped.
    const attIds = attOpen.map((x) => x.id);
    const newAttSignature = attIds.join(',');
    if (newAttSignature !== attSignature) {
      attSignature = newAttSignature;
      for (const id of attCards.keys()) if (!attIds.includes(id)) attCards.delete(id);
      setChildren(attendanceArea, attIds.map((id) => {
        if (!attCards.has(id)) attCards.set(id, attendanceCard(id, myCheckins.get(id) ?? null));
        return attCards.get(id).node;
      }));
    }
    for (const [id, card] of attCards) card.update(myCheckins.get(id) ?? null);

    const ids = [...open, ...closed].map((q) => q.id);
    let keys = new Map();
    if (ids.length) {
      const [mine, k] = await Promise.all([
        supabase.from('responses').select('question_id, answer').eq('student_id', course.rosterId).in('question_id', ids),
        closed.length
          ? supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', closed.map((q) => q.id))
          : Promise.resolve({ data: [] }),
      ]);
      for (const r of mine.data ?? []) {
        if (status.get(r.question_id)?.kind !== 'saving') myAnswers.set(r.question_id, r.answer);
      }
      keys = new Map((k.data ?? []).map((x) => [x.question_id, x.correct_answer]));
    }
    if (stopped) return;

    // Open questions: keep existing cards (so typing isn't interrupted).
    const signature = `${open.map((q) => q.id).join(',')}|${attIds.length > 0}`;
    if (signature !== openSignature) {
      openSignature = signature;
      for (const id of cards.keys()) if (!open.some((q) => q.id === id)) cards.delete(id);
      const nodes = open.map((q) => {
        if (!cards.has(q.id)) cards.set(q.id, questionCard(q));
        return cards.get(q.id).node;
      });
      setChildren(openArea, open.length
        ? [el('p', { class: 'section-label' }, 'Now'), ...nodes]
        : attIds.length ? null
        : el('div', { class: 'card empty' },
            illustration('classroom-waiting'),
            el('h2', {}, 'Nothing presented yet'),
            el('p', {}, 'Questions show up here as soon as your instructor starts one. No need to refresh.')));
    }
    for (const c of cards.values()) c.update();

    const pastCheckins = [...myCheckins.values()].filter((a) => !attIds.includes(a.session_id));
    setChildren(earlierArea, closed.length || pastCheckins.length
      ? [el('p', { class: 'section-label' }, 'Earlier today'),
         el('div', { class: 'list' },
           pastCheckins.map((a) => el('div', { class: 'list-row' },
             el('span', { class: 'icon' }, icon('attendance')),
             el('div', { class: 'main' }, el('div', { class: 'title' }, 'Attendance'),
               el('div', { class: 'sub' }, `Checked in at ${clock(a.checked_in_at)}`)),
             el('span', { class: 'score right' }, 'Present ✓'))),
           closed.map((q) => closedRow(q, myAnswers.get(q.id) ?? null, keys.get(q.id) ?? null)))]
      : null);
  }

  // Save an answer: insert the first time, update after that.
  async function save(q, value) {
    const before = myAnswers.get(q.id);
    myAnswers.set(q.id, value);
    status.set(q.id, { kind: 'saving', text: 'Saving…' });
    cards.get(q.id)?.update();

    let error = null;
    let stillOpen = true;
    let done = false;
    if (before === undefined) {
      ({ error } = await supabase.from('responses')
        .insert({ question_id: q.id, student_id: course.rosterId, answer: value }));
      if (error?.code === '23505') error = null; // answered on another device: update instead
      else if (!error) done = true;
    }
    if (!done && !error) {
      const { data, error: updateError } = await supabase.from('responses')
        .update({ answer: value })
        .eq('question_id', q.id).eq('student_id', course.rosterId)
        .select('answer');
      error = updateError;
      stillOpen = !updateError && data.length > 0;
    }
    if (error?.code === '42501') stillOpen = false;

    if (!stillOpen || error) {
      if (before === undefined) myAnswers.delete(q.id); else myAnswers.set(q.id, before);
      status.set(q.id, {
        kind: 'error',
        text: !stillOpen ? 'This question just closed, so your answer couldn\'t be saved.'
          : error.code === '23514' ? error.message
          : 'Couldn\'t save. Check your connection and try again.',
      });
      cards.get(q.id)?.update();
      if (!stillOpen) refresh();
      return false;
    }
    status.set(q.id, { kind: 'saved' });
    cards.get(q.id)?.update();
    return true;
  }

  function statusLine(q, savedText) {
    const s = status.get(q.id);
    if (s?.kind === 'saving') return el('p', { class: 'message info', role: 'status' }, s.text);
    if (s?.kind === 'error') return el('p', { class: 'message error', role: 'alert' }, s.text);
    if (myAnswers.has(q.id)) return el('p', { class: 'message ok', role: 'status' }, savedText);
    return null;
  }

  // ---------------------------------------------------------------------
  // Attendance check-in: type the code from the screen; the phone sends its
  // best location reading. A check-in whose location can't be confirmed
  // still counts, and the student sees how to fix their phone's settings.
  // ---------------------------------------------------------------------
  function attendanceCard(sessionId, existing) {
    const info = detectDevice();
    let checkin = existing;   // { checked_in_at, location_status, accuracy_m, error_code }
    let lastReading = null;   // the reading sent with the last try
    let reading = null;       // Promise of a reading in progress or ready
    let busy = false;
    let message = null;       // { kind, text }

    const input = el('input', {
      type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', autocomplete: 'off',
      class: 'code-input', placeholder: '0000', 'aria-label': 'Attendance code', enterkeyhint: 'go',
    });
    const startReading = () => { reading = reading ?? readLocation(); return reading; };
    input.addEventListener('focus', startReading); // start finding the location while they type
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); });
    const submit = el('button', { type: 'submit' }, 'Check in');
    const form = el('form', {
      class: 'code-form',
      onSubmit(e) { e.preventDefault(); send(true); },
    }, input, submit);
    const body = el('div');
    const node = el('div', { class: 'card live-question attendance-checkin' },
      el('div', { class: 'q-meta' }, el('span', { class: 'badge open' }, 'Open'), el('span', { class: 'badge type' }, 'Attendance')),
      body);

    async function send(withCode) {
      if (busy) return;
      const code = input.value.trim();
      if (withCode && !/^\d{4}$/.test(code)) {
        message = { kind: 'error', text: 'Type the 4-digit code from the screen.' };
        draw();
        input.focus();
        return;
      }
      busy = true;
      message = { kind: 'info', text: 'Finding your location… (up to 10 seconds)' };
      draw();
      const r = await startReading();
      message = { kind: 'info', text: 'Checking you in…' };
      draw();
      const { data, error } = await supabase.rpc('check_in', {
        p_session_id: sessionId, p_code: withCode ? code : null,
        p_lat: r.lat ?? null, p_lng: r.lng ?? null, p_accuracy: r.accuracy ?? null,
        p_error_code: r.errorCode ?? null, p_device: info.device, p_browser: info.browser,
      });
      busy = false;
      if (stopped) return;
      const row = data?.[0];
      if (error || !row) {
        message = { kind: 'error', text: /closed/i.test(error?.message ?? '') ? 'Attendance just closed.' : 'Couldn\'t check in. Check your connection and try again.' };
        draw();
        if (/closed/i.test(error?.message ?? '')) refresh();
        return;
      }
      if (row.result === 'wrong_code') {
        const left = row.wrong_tries_left;
        message = { kind: 'error', text: `That code isn't right. Check the screen: the code changes every 30 seconds.${left <= 3 ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}` };
        input.value = '';
        draw();
        return;
      }
      if (row.result === 'locked') {
        message = { kind: 'error', text: 'Too many wrong codes. Ask your instructor to mark you present.' };
        draw();
        return;
      }
      reading = null; // the next try takes a fresh reading
      lastReading = r;
      checkin = { checked_in_at: row.checked_in_at, location_status: row.location_status, accuracy_m: r.accuracy ?? null, error_code: r.errorCode ?? null };
      message = null;
      draw();
    }

    function fixBox(problem) {
      const fix = fixSteps(problem, info);
      if (!fix) return null;
      return el('div', { class: 'fix-box' },
        el('strong', {}, fix.title),
        el('p', {}, fix.text),
        el('ol', {}, fix.steps.map((step) => el('li', {}, step))));
    }

    function draw() {
      submit.disabled = busy;
      input.disabled = busy;
      const note = message ? el('p', { class: `message ${message.kind}`, role: message.kind === 'error' ? 'alert' : 'status' }, message.text) : null;
      if (!checkin) {
        setChildren(body,
          el('h2', { class: 'prompt' }, 'Check in for today'),
          info.inApp ? fixBox('in_app') : null,
          el('label', {}, 'Type the code on the screen'),
          form,
          note,
          el('p', { class: 'small' }, 'Your phone will ask to use your location. Tap Allow. Only your distance from your instructor is saved, not where you are.'));
        return;
      }
      const flagged = checkin.location_status === 'unverified' || checkin.location_status === 'failed';
      const problem = flagged
        ? problemFor({ errorCode: lastReading?.errorCode ?? checkin.error_code ?? null, accuracy: lastReading?.accuracy ?? checkin.accuracy_m ?? null, status: checkin.location_status }, info)
        : null;
      setChildren(body,
        el('h2', { class: 'prompt' }, 'You\'re checked in ✓'),
        el('p', { class: 'message ok', role: 'status' }, `Checked in at ${clock(checkin.checked_in_at)}.${flagged ? '' : ' You\'re all set.'}`),
        flagged ? [
          el('p', {}, 'We couldn\'t confirm your location, so your instructor may review this check-in. You still count as present.'),
          problem ? fixBox(problem) : null,
          el('button', { type: 'button', class: 'secondary', disabled: busy, onClick: () => send(false) }, busy ? 'Trying…' : 'Try again'),
          note,
        ] : null);
    }

    draw();
    return {
      node,
      update(row) {
        // The instructor may mark a student present (or absent) meanwhile.
        if (busy) return;
        const changed = (row?.location_status ?? null) !== (checkin?.location_status ?? null);
        if (!row && checkin) { checkin = null; lastReading = null; }
        else if (row && changed) checkin = row;
        if (changed) draw();
      },
    };
  }

  // ---------------------------------------------------------------------
  // One card per open question
  // ---------------------------------------------------------------------
  function questionCard(q) {
    const statusSlot = el('div');
    const meta = el('div', { class: 'q-meta' },
      el('span', { class: 'badge open' }, 'Open'),
      el('span', { class: 'badge type' }, TYPES[q.type]?.short ?? 'Question'));
    const node = el('div', { class: 'card live-question' }, meta, el('h2', { class: 'prompt' }, q.prompt));
    let update = () => {};

    if (q.type === 'multiple_choice') {
      const buttons = q.options.map((text, i) => el('button', {
        type: 'button', class: 'option-button',
        onClick: () => { if (myAnswers.get(q.id) !== LETTERS[i]) save(q, LETTERS[i]); },
      }, el('span', { class: 'letter' }, LETTERS[i]), el('span', { class: 'text' }, text)));
      node.append(el('div', { class: 'options' }, buttons), statusSlot);
      update = () => {
        const mine = myAnswers.get(q.id);
        const busy = status.get(q.id)?.kind === 'saving';
        buttons.forEach((b, i) => {
          b.classList.toggle('selected', mine === LETTERS[i]);
          b.setAttribute('aria-pressed', String(mine === LETTERS[i]));
          b.disabled = busy;
        });
        setChildren(statusSlot, statusLine(q, `Answer ${mine} saved ✓ You can change it until the question closes.`));
      };
    } else if (q.type === 'word_answer' || q.type === 'discussion') {
      const long = q.type === 'discussion';
      const max = long ? 1000 : 60;
      const field = long
        ? el('textarea', { rows: '5', maxlength: String(max), 'aria-label': 'Your reply', placeholder: 'Write your reply…' })
        : el('input', { type: 'text', maxlength: String(max), 'aria-label': 'Your answer', placeholder: 'Type your answer', autocomplete: 'off', enterkeyhint: 'send' });
      const counter = el('div', { class: 'char-count' });
      const submit = el('button', { type: 'submit' }, 'Submit');
      let dirty = false;
      const showCount = () => { counter.textContent = `${field.value.length} / ${max}`; };
      field.addEventListener('input', () => { dirty = true; showCount(); });
      node.append(el('form', {
        class: 'answer-form',
        async onSubmit(e) {
          e.preventDefault();
          const value = field.value.trim();
          if (!value) { field.focus(); return; }
          if (await save(q, value)) dirty = false;
        },
      }, field, counter, submit), statusSlot);
      update = () => {
        const mine = myAnswers.get(q.id);
        if (!dirty && mine !== undefined && document.activeElement !== field) field.value = mine;
        showCount();
        submit.disabled = status.get(q.id)?.kind === 'saving';
        submit.textContent = mine !== undefined ? (long ? 'Update reply' : 'Update answer') : 'Submit';
        setChildren(statusSlot, statusLine(q, long
          ? 'Reply sent ✓ You can edit it until the question closes.'
          : `Sent ✓ "${mine}". You can change it until the question closes.`));
      };
    } else if (q.type === 'click_target') {
      const max = q.max_clicks ?? 1;
      let draft = null; // points not yet sent
      const img = el('img', { alt: 'Image to tap on', draggable: 'false' });
      const dots = el('div');
      const wrap = el('div', { class: 'target-wrap', onClick: (e) => {
        const r = img.getBoundingClientRect();
        const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
        const point = [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
        draft = draft ?? [];
        if (draft.length < max) {
          draft.push(point);
        } else {
          // All taps used: move the dot nearest to this tap.
          const dist = ([a, b]) => (a - x) ** 2 + (b - y) ** 2;
          const nearest = draft.reduce((best, p, i) => (dist(p) < dist(draft[best]) ? i : best), 0);
          draft[nearest] = point;
        }
        update();
      } }, img, dots);
      const clear = el('button', { type: 'button', class: 'secondary', onClick: () => { draft = []; update(); } }, 'Clear');
      const submit = el('button', { type: 'button', onClick: async () => {
        if (!draft?.length) return;
        if (await save(q, JSON.stringify(draft))) draft = null;
      } }, 'Submit');
      node.append(
        el('p', { class: 'muted', style: 'margin-top:-6px' }, max === 1 ? 'Tap the image once. Tap again to move your dot.' : `Tap the image ${max} times. Tap near a dot to move it.`),
        wrap, el('div', { class: 'target-actions' }, clear, submit), statusSlot);
      signedUrl('question-images', q.image_path).then((url) => { img.src = url; })
        .catch(() => setChildren(statusSlot, el('p', { class: 'message error' }, 'The image couldn\'t load. Pull down to refresh.')));
      update = () => {
        const points = draft ?? parseClicks(myAnswers.get(q.id) ?? '[]');
        setChildren(dots, points.map(([x, y], i) => el('span', { class: 'target-dot', style: `left:${x * 100}%;top:${y * 100}%` }, max > 1 ? String(i + 1) : '')));
        const busy = status.get(q.id)?.kind === 'saving';
        submit.disabled = busy || !draft?.length;
        clear.disabled = busy || !points.length;
        submit.textContent = myAnswers.has(q.id) ? 'Update answer' : 'Submit';
        setChildren(statusSlot, draft
          ? el('p', { class: 'muted', role: 'status' }, `${draft.length} of ${max} tap${max === 1 ? '' : 's'} placed. Tap Submit to send.`)
          : statusLine(q, 'Sent ✓ You can tap again and resubmit until the question closes.'));
      };
    } else if (q.type === 'file_upload') {
      const input = el('input', { type: 'file', accept: 'image/*,application/pdf' });
      const zone = el('label', { class: 'dropzone' },
        icon('cloud'),
        el('div', {}, el('strong', {}, 'Choose a photo or PDF'), ' or take a picture'),
        el('div', { class: 'small', style: 'margin-top:4px' }, 'Photos, or PDFs up to 20 MB'),
        input);
      input.addEventListener('change', async () => {
        const file = input.files[0];
        input.value = '';
        if (!file) return;
        status.set(q.id, { kind: 'saving', text: 'Uploading…' });
        update();
        try {
          const { blob, ext, type } = await prepareUpload(file);
          if (blob.size > 20 * 1024 * 1024) throw new Error('That file is over 20 MB.');
          const path = `${q.id}/${course.rosterId}/${Date.now()}.${ext}`;
          const { error } = await supabase.storage.from('submissions').upload(path, blob, { contentType: type, upsert: false });
          if (error) throw error;
          status.delete(q.id);
          await save(q, path);
        } catch (err) {
          status.set(q.id, { kind: 'error', text: /closed|row-level|403|Unauthorized/i.test(err.message ?? '')
            ? 'This question has closed, so the file couldn\'t be turned in.'
            : `Couldn't upload: ${err.message ?? 'please try again.'}` });
          update();
        }
      });
      node.append(zone, statusSlot);
      update = () => {
        zone.style.pointerEvents = status.get(q.id)?.kind === 'saving' ? 'none' : '';
        setChildren(statusSlot, statusLine(q, 'File turned in ✓ You can choose another to replace it until the question closes.'));
      };
    }

    update();
    return { node, update: () => update() };
  }

  function closedRow(q, mine, correct) {
    let sub;
    let score = null;
    if (mine === null) sub = 'You didn\'t answer this one.';
    else sub = `Your answer: ${describeAnswer(q, mine)}`;
    if (hasCorrectAnswer(q, correct) && mine !== null) {
      score = isCorrect(q, mine, correct)
        ? el('span', { class: 'score right' }, '✓ Correct')
        : el('span', { class: 'score' }, `Correct: ${q.type === 'word_answer' ? correct.split('\n')[0] : correct}`);
    } else if (mine !== null) {
      score = el('span', { class: 'score right' }, '✓');
    }
    return el('div', { class: 'list-row' },
      el('span', { class: 'icon' }, icon(TYPES[q.type]?.icon ?? 'list')),
      el('div', { class: 'main' }, el('div', { class: 'title' }, q.prompt), el('div', { class: 'sub' }, sub)),
      score);
  }

  refresh();
  return {
    refresh,
    stop() { stopped = true; },
  };
}

const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function describeAnswer(q, answer) {
  if (answer === null || answer === undefined) return '';
  switch (q.type) {
    case 'multiple_choice': {
      const text = q.options?.[LETTERS.indexOf(answer)];
      return text ? `${answer}. ${text}` : answer;
    }
    case 'click_target': {
      const n = parseClicks(answer).length;
      return `${n} tap${n === 1 ? '' : 's'} on the image`;
    }
    case 'file_upload': return 'File turned in';
    case 'discussion': return answer.length > 90 ? `${answer.slice(0, 90)}…` : answer;
    default: return answer;
  }
}

// Shrink photos before upload (a phone photo can be 5+ MB). PDFs and images
// the browser can't decode (some HEIC) go up unchanged.
async function prepareUpload(file) {
  const type = file.type || (/\.heic$/i.test(file.name) ? 'image/heic' : /\.pdf$/i.test(file.name) ? 'application/pdf' : '');
  if (type === 'application/pdf') return { blob: file, ext: 'pdf', type };
  if (!type.startsWith('image/')) throw new Error('Choose a photo or a PDF.');
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_UPLOAD_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (blob) return { blob, ext: 'jpg', type: 'image/jpeg' };
  } catch { /* fall through */ }
  const ext = type === 'image/heic' || type === 'image/heif' ? 'heic' : type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  return { blob: file, ext, type };
}
