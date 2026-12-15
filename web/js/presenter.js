// Full-screen presenting mode for the projector.
//
// Flow for each question (the buttons along the bottom):
//   Open       question is open; students answer; only the number answered shows
//   Closed     question is closed; still no results shown
//   Responses  results revealed as an SVG bar chart (percentages or counts)
// Arrow keys (or the ‹ › buttons) move between the session's questions.
// Esc or the × button leaves presenting mode. Names are never shown.
import { supabase, el } from './common.js';

const LETTERS = 'ABCDEFGHIJ';
const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

// Horizontal bar drawn in SVG so it stays sharp on a projector at any size.
function bar(pct, correct) {
  return svg('svg', { class: 'p-bar', viewBox: '0 0 100 10', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    svg('rect', { x: 0, y: 0, width: 100, height: 10, class: 'p-bar-track' }),
    svg('rect', { x: 0, y: 0, width: Math.max(0, Math.min(100, pct)), height: 10, class: correct ? 'p-bar-fill correct' : 'p-bar-fill' }));
}

export function present({ course, classSession, questions, startIndex = 0, openOnStart = false, onExit }) {
  let exited = false;
  const state = {
    questions: questions.slice(),
    index: startIndex,
    showResults: false,
    asCounts: false,
    showAnswer: false,
    responses: [],      // answers for the current question
    correct: null,      // correct letter for the current question, if any
    signedIn: null,     // students in the course who have signed in
    busy: false,
  };

  const overlay = el('div', { class: 'presenter', role: 'dialog', 'aria-label': 'Presenting question' });
  document.body.append(overlay);
  document.body.classList.add('presenting');

  const current = () => state.questions[state.index];

  async function loadQuestionList() {
    const { data } = await supabase.from('questions')
      .select('id, position, prompt, options, is_open, opened_at, closed_at')
      .eq('session_id', classSession.id)
      .order('position').order('created_at');
    if (data) {
      const id = current()?.id;
      state.questions = data;
      const i = data.findIndex((q) => q.id === id);
      if (i >= 0) state.index = i;
      else state.index = Math.min(state.index, data.length - 1);
    }
  }

  async function loadResults() {
    const q = current();
    if (!q) return;
    const [r, k] = await Promise.all([
      supabase.from('responses').select('answer').eq('question_id', q.id),
      supabase.from('answer_keys').select('correct_answer').eq('question_id', q.id).maybeSingle(),
    ]);
    if (current()?.id !== q.id) return; // moved on meanwhile
    state.responses = r.data ?? [];
    state.correct = k.data?.correct_answer ?? null;
  }

  async function refresh() {
    if (exited) return;
    await loadQuestionList();
    await loadResults();
    render();
  }

  let timer = null;
  const scheduleRefresh = () => { clearTimeout(timer); timer = setTimeout(refresh, 300); };

  const channel = supabase.channel(`presenter-${classSession.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'responses' }, scheduleRefresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'questions', filter: `session_id=eq.${classSession.id}` }, scheduleRefresh)
    .subscribe((status) => { if (status === 'SUBSCRIBED') scheduleRefresh(); });

  // Safety net in case a live update is missed.
  const poll = setInterval(refresh, 15000);

  supabase.from('roster').select('id', { count: 'exact', head: true })
    .eq('course_id', course.id).not('auth_user_id', 'is', null)
    .then(({ count }) => { state.signedIn = count ?? null; render(); });

  async function setOpen(open) {
    const q = current();
    if (!q || state.busy) return;
    state.busy = true;
    render();
    if (open) {
      await supabase.from('questions').update({ is_open: false })
        .eq('session_id', classSession.id).eq('is_open', true).neq('id', q.id);
    }
    const { error } = await supabase.from('questions').update({ is_open: open }).eq('id', q.id);
    state.busy = false;
    if (error) alert(error.message);
    await refresh();
  }

  function go(delta) {
    const next = state.index + delta;
    if (next < 0 || next >= state.questions.length) return;
    state.index = next;
    state.showResults = false;
    state.showAnswer = false;
    state.responses = [];
    state.correct = null;
    render();
    loadResults().then(render);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else overlay.requestFullscreen?.().catch(() => {});
  }

  function exit() {
    if (exited) return;
    exited = true;
    clearTimeout(timer);
    clearInterval(poll);
    supabase.removeChannel(channel);
    document.removeEventListener('keydown', onKey);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    overlay.remove();
    document.body.classList.remove('presenting');
    onExit?.();
  }

  function onKey(event) {
    if (event.target.closest?.('input, textarea, select')) return;
    if (event.key === 'Escape' && !document.fullscreenElement) exit();
    else if (event.key === 'ArrowRight') go(1);
    else if (event.key === 'ArrowLeft') go(-1);
  }
  document.addEventListener('keydown', onKey);

  function render() {
    if (exited) return;
    const q = current();
    if (!q) { exit(); return; }

    const total = state.responses.length;
    const counts = {};
    for (const r of state.responses) counts[r.answer] = (counts[r.answer] ?? 0) + 1;
    const stage = state.showResults ? 'responses' : q.is_open ? 'open' : q.opened_at ? 'closed' : 'ready';
    const revealCorrect = state.showResults && state.showAnswer && state.correct;

    const optionRows = q.options.map((text, i) => {
      const letter = LETTERS[i];
      const n = counts[letter] ?? 0;
      const pct = total ? (n / total) * 100 : 0;
      const isCorrect = revealCorrect && letter === state.correct;
      return el('li', { class: `p-option${state.showResults ? ' with-results' : ''}${isCorrect ? ' correct' : ''}` },
        el('span', { class: 'p-letter' }, letter),
        el('span', { class: 'p-text' }, text, isCorrect ? el('span', { class: 'p-check', 'aria-label': 'correct answer' }, ' ✓') : null),
        state.showResults ? el('span', { class: 'p-chart' }, bar(pct, isCorrect)) : null,
        state.showResults
          ? el('span', { class: 'p-value' },
              state.asCounts ? String(n) : el('span', {}, String(Math.round(pct)), el('sup', {}, '%')))
          : null);
    });

    const stageButton = (key, label, onClick, disabled = false) => el('button', {
      type: 'button',
      class: `p-stage${stage === key ? ' active' : ''}`,
      'aria-pressed': stage === key ? 'true' : 'false',
      disabled: disabled || state.busy,
      onClick,
    }, label);

    const progressPct = state.signedIn ? Math.min(100, (total / state.signedIn) * 100) : 0;

    overlay.replaceChildren(
      el('div', { class: 'p-top' },
        el('span', { class: 'p-count-label' }, `Question ${state.index + 1} of ${state.questions.length}`),
        el('span', { class: `badge ${state.correct ? '' : 'neutral'}` }, state.correct ? 'Has a correct answer' : 'No correct answer'),
        el('button', { type: 'button', class: 'p-icon', title: 'Full screen', 'aria-label': 'Full screen', onClick: toggleFullscreen }, '⛶'),
        el('button', { type: 'button', class: 'p-icon', title: 'Exit (Esc)', 'aria-label': 'Exit presenting', onClick: exit }, '×')),
      el('h1', { class: 'p-prompt' }, q.prompt),
      el('ol', { class: 'p-options' }, optionRows),
      el('div', { class: 'p-bottom' },
        el('div', { class: 'p-progress' },
          el('span', { class: 'p-answered' },
            el('strong', {}, String(total)),
            state.signedIn ? ` / ${state.signedIn} answered` : ' answered'),
          el('div', { class: 'p-track' }, el('div', { class: 'p-fill', style: `width:${progressPct}%` }))),
        el('div', { class: 'p-controls' },
          el('div', { class: 'p-nav' },
            el('button', { type: 'button', class: 'p-icon', 'aria-label': 'Previous question', disabled: state.index === 0, onClick: () => go(-1) }, '‹'),
            el('button', { type: 'button', class: 'p-icon', 'aria-label': 'Next question', disabled: state.index >= state.questions.length - 1, onClick: () => go(1) }, '›')),
          el('div', { class: 'p-stages' },
            stageButton('open', q.is_open ? 'Open' : q.opened_at ? 'Reopen' : 'Open', () => { state.showResults = false; if (!q.is_open) setOpen(true); else render(); }),
            stageButton('closed', 'Closed', () => { state.showResults = false; if (q.is_open) setOpen(false); else render(); }, !q.opened_at && !q.is_open),
            stageButton('responses', 'Responses', () => { state.showResults = true; render(); }, !q.opened_at && !q.is_open)),
          el('div', { class: 'p-options-toggles' },
            state.showResults
              ? el('button', { type: 'button', class: 'p-link', onClick: () => { state.asCounts = !state.asCounts; render(); } },
                  state.asCounts ? 'Show percentages' : 'Show counts')
              : null,
            state.showResults && state.correct
              ? el('button', { type: 'button', class: 'p-link', onClick: () => { state.showAnswer = !state.showAnswer; render(); } },
                  state.showAnswer ? 'Hide correct answer' : 'Show correct answer')
              : null))),
    );
  }

  // Fill the screen. This must run during the click that started presenting;
  // if the browser refuses, the overlay still fills the window.
  overlay.requestFullscreen?.().catch(() => {});
  render();
  if (openOnStart) setOpen(true); else refresh();

  return { exit };
}
