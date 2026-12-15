// Student view of live polls: shows the open question(s) in the student's
// courses, lets them answer and change their answer until it closes, and
// shows how they did on the last question closed today.
import { supabase, el, setChildren } from './common.js';

const LETTERS = 'ABCDEFGHIJ';
const SAFETY_REFRESH_MS = 20000; // in case a live update is missed (phone asleep, weak Wi-Fi)

export async function startLivePolls(courses, container) {
  const courseName = new Map(courses.map((c) => [c.course_id, c.course_name]));
  const showCourse = courses.length > 1;

  // This student's roster row in each course (needed to save an answer).
  const { data: rosterRows, error: rosterError } = await supabase.from('roster').select('id, course_id');
  if (rosterError) {
    container.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'message error' }, rosterError.message)));
    return;
  }
  const rosterIdFor = new Map(rosterRows.map((r) => [r.course_id, r.id]));

  const myAnswers = new Map();   // question_id -> letter
  const saving = new Map();      // question_id -> 'saving' | 'saved' | error text
  let openQuestions = [];
  let lastClosed = null;         // { q, mine, correct }

  async function refresh() {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [openRes, closedRes] = await Promise.all([
      supabase.from('questions')
        .select('id, prompt, options, opened_at, class_sessions(course_id)')
        .eq('is_open', true)
        .order('opened_at'),
      supabase.from('questions')
        .select('id, prompt, options, closed_at, class_sessions(course_id)')
        .eq('is_open', false)
        .gte('closed_at', startOfToday.toISOString())
        .order('closed_at', { ascending: false })
        .limit(1),
    ]);
    if (openRes.error || closedRes.error) {
      render((openRes.error || closedRes.error).message);
      return;
    }
    // Only courses this user is a student in (an instructor testing the
    // student page would otherwise also see their own courses' questions).
    const mineOnly = (q) => rosterIdFor.has(q.class_sessions?.course_id);
    openQuestions = openRes.data.filter(mineOnly);
    const closed = closedRes.data.filter(mineOnly)[0] ?? null;

    const ids = [...openQuestions.map((q) => q.id), ...(closed ? [closed.id] : [])];
    if (ids.length) {
      const { data: mine } = await supabase.from('responses').select('question_id, answer').in('question_id', ids);
      for (const r of mine ?? []) {
        if (saving.get(r.question_id) !== 'saving') myAnswers.set(r.question_id, r.answer);
      }
    }

    lastClosed = null;
    if (closed) {
      const { data: key } = await supabase.from('answer_keys')
        .select('correct_answer').eq('question_id', closed.id).maybeSingle();
      lastClosed = { q: closed, mine: myAnswers.get(closed.id) ?? null, correct: key?.correct_answer ?? null };
    }
    render();
  }

  async function answer(q, letter) {
    const studentId = rosterIdFor.get(q.class_sessions.course_id);
    const before = myAnswers.get(q.id);
    myAnswers.set(q.id, letter);
    saving.set(q.id, 'saving');
    render();

    let error = null;
    let stillOpen = true;
    if (before === undefined) {
      ({ error } = await supabase.from('responses')
        .insert({ question_id: q.id, student_id: studentId, answer: letter }));
      if (error?.code === '23505') error = null; // already answered on another tap/device: fall through to update
      else if (!error) { saving.set(q.id, 'saved'); render(); return; }
    }
    if (!error) {
      const { data, error: updateError } = await supabase.from('responses')
        .update({ answer: letter })
        .eq('question_id', q.id).eq('student_id', studentId)
        .select('answer');
      error = updateError;
      stillOpen = !updateError && data.length > 0;
    }

    if (error && error.code === '42501') stillOpen = false;
    if (!stillOpen) {
      saving.set(q.id, 'This question just closed, so your answer couldn\'t be changed.');
      if (before === undefined) myAnswers.delete(q.id); else myAnswers.set(q.id, before);
      refresh();
      return;
    }
    if (error) {
      saving.set(q.id, 'Couldn\'t save. Check your connection and tap your answer again.');
      if (before === undefined) myAnswers.delete(q.id); else myAnswers.set(q.id, before);
    } else {
      saving.set(q.id, 'saved');
    }
    render();
  }

  function questionCard(q) {
    const mine = myAnswers.get(q.id);
    const state = saving.get(q.id);
    let status = null;
    if (state === 'saving') status = el('p', { class: 'message info' }, 'Saving…');
    else if (state && state !== 'saved') status = el('p', { class: 'message error', role: 'alert' }, state);
    else if (mine) status = el('p', { class: 'message ok' }, `Answer ${mine} saved ✓ You can change it until the question closes.`);

    return el('div', { class: 'card live-question' },
      showCourse ? el('p', { class: 'small', style: 'margin:0 0 6px' }, courseName.get(q.class_sessions.course_id) ?? '') : null,
      el('h1', { class: 'prompt' }, q.prompt),
      el('div', { class: 'options' },
        q.options.map((text, i) => {
          const letter = LETTERS[i];
          return el('button', {
            type: 'button',
            class: `option-button${mine === letter ? ' selected' : ''}`,
            'aria-pressed': mine === letter ? 'true' : 'false',
            disabled: state === 'saving',
            onClick: () => { if (mine !== letter) answer(q, letter); },
          }, el('span', { class: 'letter' }, letter), el('span', {}, text));
        })),
      status,
    );
  }

  function lastClosedCard() {
    if (!lastClosed) return null;
    const { q, mine, correct } = lastClosed;
    const label = (letter) => `${letter}. ${q.options[LETTERS.indexOf(letter)] ?? ''}`;
    let result;
    if (!mine) result = el('p', {}, 'You didn\'t answer this one.');
    else if (!correct) result = el('p', {}, 'Your answer: ', el('strong', {}, label(mine)));
    else if (mine === correct) result = el('p', { class: 'message ok' }, '✓ Correct: ', label(mine));
    else result = el('p', {}, 'Your answer: ', el('strong', {}, label(mine)), el('br'), 'Correct answer: ', el('strong', {}, label(correct)));
    return el('div', { class: 'card' },
      el('p', { class: 'small', style: 'margin:0 0 6px' }, 'Last question (closed)'),
      el('p', {}, el('strong', {}, q.prompt)),
      result);
  }

  function render(errorText = null) {
    const waiting = el('div', { class: 'card waiting' },
      el('h1', {}, 'No question right now'),
      el('p', {}, 'When your instructor opens a question, it will appear here on its own. No need to refresh.'));
    setChildren(container,
      errorText ? el('div', { class: 'card' }, el('p', { class: 'message error' }, errorText)) : null,
      openQuestions.length ? openQuestions.map(questionCard) : waiting,
      lastClosedCard(),
    );
  }

  // Live updates: any change to a question this student can see triggers a
  // refresh. A small random delay spreads out a full lecture's requests.
  let timer = null;
  const scheduleRefresh = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150 + Math.random() * 1200);
  };
  supabase.channel('student-questions')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'questions' }, scheduleRefresh)
    .subscribe((status) => { if (status === 'SUBSCRIBED') scheduleRefresh(); });

  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, SAFETY_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

  await refresh();
}
