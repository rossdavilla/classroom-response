// Instructor controls for polls: class sessions, questions of five types,
// open/close, live results, and the full-screen presenter.
import { supabase, el, setChildren, showMessage } from './common.js';
import { present } from './presenter.js';
import { LETTERS, TYPES, icon, wordCounts, parseClicks, signedUrl } from './questions.js';

const MAX_OPTIONS = 10;

let channel = null;          // Realtime subscription for the session on screen
let refreshTimer = null;

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
const formatDate = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

function stopLive() {
  if (channel) supabase.removeChannel(channel);
  channel = null;
  clearTimeout(refreshTimer);
}

export function pollsCard(course) {
  stopLive();
  const card = el('div', { class: 'card' }, el('h2', {}, 'Polls'), el('p', { class: 'muted' }, 'Loading…'));
  loadSessions(course, card, null);
  return card;
}

async function loadSessions(course, card, wantedId) {
  stopLive();
  const { data: sessions, error } = await supabase
    .from('class_sessions')
    .select('id, session_date, created_at')
    .eq('course_id', course.id)
    .order('session_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) { showMessage(card, error.message, 'error'); return; }

  const current = sessions.find((s) => s.id === wantedId)
    ?? sessions.find((s) => s.session_date === today())
    ?? null;
  const hasToday = sessions.some((s) => s.session_date === today());

  const select = sessions.length
    ? el('select', {
        id: 'session-select',
        style: 'width:auto;min-width:220px',
        onChange: (e) => loadSessions(course, card, e.target.value),
      },
      current ? null : el('option', { value: '' }, 'Choose a class session'),
      sessions.map((s) => el('option', { value: s.id, selected: current && s.id === current.id }, formatDate(s.session_date))))
    : null;

  const startButton = hasToday ? null : el('button', {
    type: 'button',
    async onClick(event) {
      event.target.disabled = true;
      const { data, error: insertError } = await supabase
        .from('class_sessions')
        .insert({ course_id: course.id, session_date: today() })
        .select('id')
        .single();
      if (insertError) { alert(insertError.message); event.target.disabled = false; return; }
      loadSessions(course, card, data.id);
    },
  }, 'Start today\'s session');

  const sessionArea = el('div');
  setChildren(card,
    el('h2', {}, 'Polls'),
    el('p', { class: 'small', style: 'margin-top:0' },
      'Students see a question at ', el('strong', {}, 'poll.ravilla.org'),
      ' as soon as you start it. Only one question is open at a time.'),
    el('div', { class: 'toolbar' },
      select ? el('label', { for: 'session-select', style: 'margin:0' }, 'Class session') : null,
      select,
      startButton),
    sessionArea,
  );

  if (current) {
    showSession(course, current, sessionArea);
  } else {
    sessionArea.replaceChildren(el('p', { class: 'muted', style: 'margin-top:12px' },
      sessions.length ? 'Choose a session, or start today\'s.' : 'No class sessions yet. Start today\'s session to add questions.'));
  }
}

function showSession(course, classSession, area) {
  const list = el('div', { class: 'question-list' }, el('p', { class: 'muted' }, 'Loading questions…'));
  const state = { questions: [], presenting: false };
  const openDetails = new Set(); // question ids whose reply/file lists are expanded

  async function refresh() {
    const { data: questions, error } = await supabase
      .from('questions')
      .select('id, position, prompt, type, options, image_path, max_clicks, is_open, opened_at, closed_at')
      .eq('session_id', classSession.id)
      .order('position')
      .order('created_at');
    if (error) { showMessage(list, error.message, 'error'); return; }
    state.questions = questions;
    const ids = questions.map((q) => q.id);

    let keys = [];
    let responses = [];
    let names = new Map();
    if (ids.length) {
      const needsNames = questions.some((q) => q.type === 'discussion' || q.type === 'file_upload');
      const [k, r, roster] = await Promise.all([
        supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
        supabase.from('responses').select('question_id, student_id, answer, submitted_at').in('question_id', ids),
        needsNames ? supabase.from('roster').select('id, name').eq('course_id', course.id) : Promise.resolve({ data: [] }),
      ]);
      if (k.error || r.error) { showMessage(list, (k.error || r.error).message, 'error'); return; }
      keys = k.data;
      responses = r.data;
      names = new Map((roster.data ?? []).map((x) => [x.id, x.name]));
    }
    const keyOf = new Map(keys.map((k) => [k.question_id, k.correct_answer]));
    const byQuestion = new Map();
    for (const r of responses) {
      if (!byQuestion.has(r.question_id)) byQuestion.set(r.question_id, []);
      byQuestion.get(r.question_id).push(r);
    }

    if (questions.length === 0) {
      list.replaceChildren(el('p', { class: 'muted' }, 'No questions in this session yet. Add one below.'));
      return;
    }
    list.replaceChildren(...questions.map((q, i) => questionRow({
      q, number: i + 1, correct: keyOf.get(q.id) ?? null, responses: byQuestion.get(q.id) ?? [],
      names, classSession, refresh, openDetails,
      presentIt: () => present({ course, classSession, questions: state.questions, startIndex: i, onExit: refresh }),
    })));
  }

  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 400);
  };

  stopLive();
  channel = supabase.channel(`instructor-session-${classSession.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'responses' }, scheduleRefresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'questions', filter: `session_id=eq.${classSession.id}` }, scheduleRefresh)
    .subscribe((status) => { if (status === 'SUBSCRIBED') scheduleRefresh(); });

  area.replaceChildren(list, addQuestionForm(course, classSession, state, refresh));
  refresh();
}

function bars(items, total, correct = null) {
  return el('ul', { class: 'option-results' },
    items.map(({ key, label, n }) => {
      const pct = total ? Math.round((n / total) * 100) : 0;
      return el('li', { class: key && key === correct ? 'correct' : '' },
        el('span', { class: 'bar', style: `width:${pct}%` }),
        el('span', { class: 'label' }, label, key && key === correct ? ' ✓' : ''),
        el('span', { class: 'count' }, `${n}`));
    }));
}

function questionRow({ q, number, correct, responses, names, classSession, refresh, presentIt, openDetails }) {
  const total = responses.length;
  const status = q.is_open ? ['Open', 'open'] : q.opened_at ? ['Closed', 'closed'] : ['Not started', 'draft'];

  async function close() {
    const { error } = await supabase.from('questions').update({ is_open: false }).eq('id', q.id);
    if (error) { alert(error.message); return; }
    refresh();
  }

  async function remove() {
    const warning = total
      ? `Delete question ${number}? Its ${total} answer${total === 1 ? '' : 's'} will be deleted too.`
      : `Delete question ${number}?`;
    if (!confirm(warning)) return;
    const { error } = await supabase.from('questions').delete().eq('id', q.id);
    if (error) { alert(error.message); return; }
    if (q.image_path) await supabase.storage.from('question-images').remove([q.image_path]);
    refresh();
  }

  let results = null;
  if (q.type === 'multiple_choice') {
    const counts = {};
    for (const r of responses) counts[r.answer] = (counts[r.answer] ?? 0) + 1;
    results = bars(q.options.map((text, i) => ({ key: LETTERS[i], label: `${LETTERS[i]}. ${text}`, n: counts[LETTERS[i]] ?? 0 })), total, correct);
  } else if (q.type === 'word_answer') {
    const words = wordCounts(responses.map((r) => r.answer)).slice(0, 8);
    results = words.length ? bars(words.map((w) => ({ label: w.word, n: w.count })), total) : null;
  } else if (q.type === 'discussion' || q.type === 'file_upload') {
    if (total) {
      const sorted = responses.slice().sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
      const isFile = q.type === 'file_upload';
      const listNode = el('ul', {}, sorted.map((r) => {
        const who = names.get(r.student_id) ?? 'Student';
        if (!isFile) return el('li', {}, el('strong', {}, `${who}: `), r.answer);
        const link = el('a', { href: '#', target: '_blank', rel: 'noopener' }, 'Open file');
        signedUrl('submissions', r.answer).then((url) => { link.href = url; }).catch(() => { link.textContent = 'File missing'; });
        return el('li', {}, el('strong', {}, who), ' · ', link);
      }));
      const details = el('details', { class: 'replies', open: openDetails.has(q.id),
        onToggle: (e) => { if (e.target.open) openDetails.add(q.id); else openDetails.delete(q.id); } },
      el('summary', {}, isFile ? `Show ${total} file${total === 1 ? '' : 's'} (with names; not shown when presenting)`
        : `Show ${total} repl${total === 1 ? 'y' : 'ies'} (with names; names never show when presenting)`),
      listNode);
      results = details;
    }
  } else if (q.type === 'click_target') {
    const img = el('img', { class: 'q-thumb', alt: 'Target image' });
    signedUrl('question-images', q.image_path).then((url) => { img.src = url; }).catch(() => {});
    const taps = responses.reduce((n, r) => n + parseClicks(r.answer).length, 0);
    results = el('div', {}, img, el('p', { class: 'small', style: 'margin-top:6px' },
      `${q.max_clicks} tap${q.max_clicks === 1 ? '' : 's'} per student · ${taps} taps so far. Present to see the heat map.`));
  }

  return el('div', { class: `question-row ${status[1]}` },
    el('div', { class: 'q-head' },
      el('strong', {}, `Q${number}. ${q.prompt}`),
      el('div', { class: 'q-badges' },
        el('span', { class: 'badge type' }, TYPES[q.type]?.short ?? q.type),
        el('span', { class: `badge ${status[1]}` }, status[0]))),
    results,
    el('div', { class: 'toolbar', style: 'margin-top:8px' },
      el('span', { class: 'muted', style: 'flex:1' },
        `${total} ${q.type === 'discussion' ? 'repl' + (total === 1 ? 'y' : 'ies') : q.type === 'file_upload' ? 'file' + (total === 1 ? '' : 's') : 'answer' + (total === 1 ? '' : 's')}`,
        q.type === 'multiple_choice' && !correct ? ' · no correct answer' : ''),
      q.is_open ? el('button', { type: 'button', class: 'secondary', onClick: close }, 'Close') : null,
      el('button', { type: 'button', onClick: presentIt }, 'Present'),
      el('button', { type: 'button', class: 'quiet', onClick: remove }, 'Delete')),
  );
}

function addQuestionForm(course, classSession, state, refresh) {
  let type = 'multiple_choice';
  const message = el('div');
  const prompt = el('textarea', { id: 'q-prompt', rows: '2', required: true });
  const options = el('textarea', { id: 'q-options', rows: '4', placeholder: 'One answer choice per line, e.g.\nFixed ratio\nVariable ratio\nFixed interval\nVariable interval' });
  const correct = el('select', { id: 'q-correct' });
  const image = el('input', { type: 'file', id: 'q-image', accept: 'image/png,image/jpeg,image/webp,image/gif' });
  const clicks = el('select', { id: 'q-clicks', style: 'width:auto' }, [1, 2, 3, 4, 5].map((n) => el('option', { value: String(n) }, `${n} tap${n === 1 ? '' : 's'}`)));
  const picker = el('div', { class: 'type-picker', role: 'group', 'aria-label': 'Question type' });
  const fields = el('div');
  const submit = el('button', { type: 'submit' }, 'Add question');

  const PLACEHOLDERS = {
    multiple_choice: 'e.g. Which reinforcement schedule produces the most persistent behavior?',
    word_answer: 'e.g. Using one word, describe a friend\'s relationship.',
    discussion: 'e.g. What is one thing you learned today that you\'ll use in your own relationships?',
    click_target: 'e.g. Tap the image 2 times to show what percentage of men and women you think cheat.',
    file_upload: 'e.g. Upload a photo or PDF of today\'s activity.',
  };
  const HELP = {
    word_answer: 'Students type a word or short phrase (up to 60 characters). Results show as a ranked list or a word cloud.',
    discussion: 'Students write a reply (up to 1000 characters). The projector shows replies newest first, without names.',
    click_target: 'Students tap on your image. Results show as a heat map on top of it.',
    file_upload: 'Students upload a photo or PDF (photos are shrunk to save space). Files are listed here with names, and are never shown when presenting.',
  };

  const optionLines = () => options.value.split('\n').map((s) => s.trim()).filter(Boolean);
  function updateCorrectChoices() {
    const keep = correct.value;
    correct.replaceChildren(
      el('option', { value: '' }, 'No correct answer (opinion question)'),
      ...optionLines().slice(0, MAX_OPTIONS).map((text, i) =>
        el('option', { value: LETTERS[i], selected: LETTERS[i] === keep }, `${LETTERS[i]}. ${text}`)));
  }
  options.addEventListener('input', updateCorrectChoices);

  function renderType() {
    setChildren(picker, Object.entries(TYPES).map(([key, t]) => el('button', {
      type: 'button', class: key === type ? 'active' : '', 'aria-pressed': String(key === type),
      onClick: () => { type = key; renderType(); },
    }, el('span', { style: 'display:inline-flex;width:18px;height:18px;vertical-align:-3px;margin-right:6px' }, icon(t.icon)), t.label)));
    prompt.placeholder = PLACEHOLDERS[type];
    if (type === 'multiple_choice') {
      updateCorrectChoices();
      setChildren(fields,
        el('label', { for: 'q-options' }, 'Answer choices (one per line)'), options,
        el('label', { for: 'q-correct' }, 'Correct answer'), correct);
    } else if (type === 'click_target') {
      setChildren(fields,
        el('p', { class: 'type-help' }, HELP[type]),
        el('label', { for: 'q-image' }, 'Image'), image,
        el('label', { for: 'q-clicks' }, 'Taps per student'), clicks);
    } else {
      setChildren(fields, el('p', { class: 'type-help' }, HELP[type]));
    }
    message.replaceChildren();
  }

  const form = el('form', {
    class: 'add-question',
    async onSubmit(event) {
      event.preventDefault();
      const row = {
        session_id: classSession.id,
        position: Math.max(0, ...state.questions.map((q) => q.position)) + 1,
        prompt: prompt.value.trim(),
        type,
        options: [],
      };
      if (!row.prompt) { prompt.focus(); return; }
      if (type === 'multiple_choice') {
        const choices = optionLines();
        if (choices.length < 2) { showMessage(message, 'Give at least 2 answer choices, one per line.', 'error'); return; }
        if (choices.length > MAX_OPTIONS) { showMessage(message, `Use at most ${MAX_OPTIONS} answer choices.`, 'error'); return; }
        row.options = choices;
      }
      submit.disabled = true;
      try {
        if (type === 'click_target') {
          const file = image.files[0];
          if (!file) { showMessage(message, 'Choose an image for students to tap on.', 'error'); return; }
          if (file.size > 10 * 1024 * 1024) { showMessage(message, 'That image is over 10 MB. Choose a smaller one.', 'error'); return; }
          const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[file.type] ?? 'jpg';
          const path = `${course.id}/${crypto.randomUUID()}.${ext}`;
          showMessage(message, 'Uploading image…', 'info');
          const { error: upError } = await supabase.storage.from('question-images').upload(path, file, { contentType: file.type });
          if (upError) { showMessage(message, `Image upload failed: ${upError.message}`, 'error'); return; }
          row.image_path = path;
          row.max_clicks = Number(clicks.value);
        }
        const { data, error } = await supabase.from('questions').insert(row).select('id').single();
        if (error) { showMessage(message, error.message, 'error'); return; }
        if (type === 'multiple_choice' && correct.value) {
          const { error: keyError } = await supabase.from('answer_keys')
            .insert({ question_id: data.id, correct_answer: correct.value });
          if (keyError) { showMessage(message, `Question saved, but the correct answer wasn't: ${keyError.message}`, 'error'); }
        }
        prompt.value = '';
        options.value = '';
        image.value = '';
        updateCorrectChoices();
        message.replaceChildren();
        refresh();
        prompt.focus();
      } finally {
        submit.disabled = false;
      }
    },
  },
    el('h3', {}, 'Add a question'),
    picker,
    el('label', { for: 'q-prompt' }, 'Question'),
    prompt,
    fields,
    submit,
    message,
  );
  renderType();
  return form;
}
