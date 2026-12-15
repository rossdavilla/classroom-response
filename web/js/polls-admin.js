// Instructor controls for polls: class sessions, questions, open/close,
// and live answer counts.
import { supabase, el, setChildren, showMessage } from './common.js';
import { present } from './presenter.js';

export const LETTERS = 'ABCDEFGHIJ';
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
      'Students see the open question at ', el('strong', {}, 'poll.ravilla.org'),
      ' as soon as you open it. Only one question is open at a time.'),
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
  const state = { questions: [] };

  async function refresh() {
    const { data: questions, error } = await supabase
      .from('questions')
      .select('id, position, prompt, options, is_open, opened_at, closed_at')
      .eq('session_id', classSession.id)
      .order('position')
      .order('created_at');
    if (error) { showMessage(list, error.message, 'error'); return; }
    state.questions = questions;
    const ids = questions.map((q) => q.id);

    let keys = [];
    let responses = [];
    if (ids.length) {
      const [k, r] = await Promise.all([
        supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
        supabase.from('responses').select('question_id, answer').in('question_id', ids),
      ]);
      if (k.error || r.error) { showMessage(list, (k.error || r.error).message, 'error'); return; }
      keys = k.data;
      responses = r.data;
    }
    const keyOf = new Map(keys.map((k) => [k.question_id, k.correct_answer]));
    const counts = new Map();
    for (const r of responses) {
      const c = counts.get(r.question_id) ?? {};
      c[r.answer] = (c[r.answer] ?? 0) + 1;
      counts.set(r.question_id, c);
    }

    if (questions.length === 0) {
      list.replaceChildren(el('p', { class: 'muted' }, 'No questions in this session yet. Add one below.'));
      return;
    }
    list.replaceChildren(...questions.map((q, i) =>
      questionRow(q, i + 1, keyOf.get(q.id) ?? null, counts.get(q.id) ?? {}, classSession, refresh,
        (openOnStart) => present({ course, classSession, questions: state.questions, startIndex: i, openOnStart, onExit: refresh }))));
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

  area.replaceChildren(list, addQuestionForm(classSession, state, refresh));
  refresh();
}

function questionRow(q, number, correct, counts, classSession, refresh, presentIt) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const status = q.is_open ? ['Open', 'open'] : q.opened_at ? ['Closed', 'closed'] : ['Not opened yet', 'draft'];

  async function setOpen(open) {
    if (open) {
      // Only one open question per session: close any others first.
      const { error: closeError } = await supabase.from('questions')
        .update({ is_open: false })
        .eq('session_id', classSession.id).eq('is_open', true).neq('id', q.id);
      if (closeError) { alert(closeError.message); return; }
    }
    const { error } = await supabase.from('questions').update({ is_open: open }).eq('id', q.id);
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
    refresh();
  }

  return el('div', { class: `question-row ${status[1]}` },
    el('div', { class: 'toolbar', style: 'justify-content:space-between' },
      el('strong', {}, `Q${number}. ${q.prompt}`),
      el('span', { class: `badge ${status[1]}` }, status[0])),
    el('ul', { class: 'option-results' },
      q.options.map((text, i) => {
        const letter = LETTERS[i];
        const n = counts[letter] ?? 0;
        const pct = total ? Math.round((n / total) * 100) : 0;
        return el('li', { class: letter === correct ? 'correct' : '' },
          el('span', { class: 'bar', style: `width:${pct}%` }),
          el('span', { class: 'label' }, `${letter}. ${text}`, letter === correct ? ' ✓' : ''),
          el('span', { class: 'count' }, `${n}`));
      })),
    el('div', { class: 'toolbar' },
      el('span', { class: 'muted', style: 'flex:1' },
        `${total} answer${total === 1 ? '' : 's'}`, correct ? '' : ' · no correct answer (opinion question)'),
      q.is_open
        ? el('button', { type: 'button', class: 'secondary', onClick: () => setOpen(false) }, 'Close question')
        : null,
      q.opened_at || q.is_open
        ? el('button', { type: 'button', onClick: () => presentIt(false) }, 'Present')
        : el('button', { type: 'button', onClick: () => presentIt(true) }, 'Open & present'),
      el('button', { type: 'button', class: 'secondary', onClick: remove }, 'Delete')),
  );
}

function addQuestionForm(classSession, state, refresh) {
  const message = el('div');
  const prompt = el('textarea', { id: 'q-prompt', rows: '2', required: true, placeholder: 'e.g. Which reinforcement schedule produces the most persistent behavior?' });
  const options = el('textarea', { id: 'q-options', rows: '4', required: true, placeholder: 'One answer choice per line, e.g.\nFixed ratio\nVariable ratio\nFixed interval\nVariable interval' });
  const correct = el('select', { id: 'q-correct' });

  const optionLines = () => options.value.split('\n').map((s) => s.trim()).filter(Boolean);
  function updateCorrectChoices() {
    const keep = correct.value;
    correct.replaceChildren(
      el('option', { value: '' }, 'No correct answer (opinion question)'),
      ...optionLines().slice(0, MAX_OPTIONS).map((text, i) =>
        el('option', { value: LETTERS[i], selected: LETTERS[i] === keep }, `${LETTERS[i]}. ${text}`)));
  }
  options.addEventListener('input', updateCorrectChoices);
  updateCorrectChoices();

  const form = el('form', {
    class: 'add-question',
    async onSubmit(event) {
      event.preventDefault();
      const choices = optionLines();
      if (choices.length < 2) { showMessage(message, 'Give at least 2 answer choices, one per line.', 'error'); return; }
      if (choices.length > MAX_OPTIONS) { showMessage(message, `Use at most ${MAX_OPTIONS} answer choices.`, 'error'); return; }
      const position = Math.max(0, ...state.questions.map((q) => q.position)) + 1;
      const { data, error } = await supabase.from('questions')
        .insert({ session_id: classSession.id, position, prompt: prompt.value.trim(), options: choices, type: 'multiple_choice' })
        .select('id').single();
      if (error) { showMessage(message, error.message, 'error'); return; }
      if (correct.value) {
        const { error: keyError } = await supabase.from('answer_keys')
          .insert({ question_id: data.id, correct_answer: correct.value });
        if (keyError) { showMessage(message, `Question saved, but the correct answer wasn't: ${keyError.message}`, 'error'); }
      }
      form.reset();
      updateCorrectChoices();
      if (!correct.value) message.replaceChildren();
      refresh();
      prompt.focus();
    },
  },
    el('h3', {}, 'Add a question'),
    el('label', { for: 'q-prompt' }, 'Question'),
    prompt,
    el('label', { for: 'q-options' }, 'Answer choices (one per line)'),
    options,
    el('label', { for: 'q-correct' }, 'Correct answer'),
    correct,
    el('button', { type: 'submit' }, 'Add question'),
    message,
  );
  return form;
}
