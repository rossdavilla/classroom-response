// Presenting mode for the projector. Runs in the pop-out window (popOut, see
// present-window.js), or over the dashboard if the browser blocks pop-outs.
//
// Flow for each question:
//   Start      not started yet: the prompt with "Start question" and "Skip"
//   Open       students answer; only the number answered shows
//   Closed     answers stop; still no results shown
//   Responses  closes the question (except discussion) and shows results: bar chart (multiple choice, word answer), word cloud,
//              replies (discussion), heat map (click on target), file count
// Presenting a question that was already asked reopens it. Discussion replies
// show live while open. Arrow keys (or ‹ ›) move between questions; Esc exits.
// Student names are never shown here.
import { supabase, el } from './common.js';
import { fullscreenButton } from './pop-out.js';
import { LETTERS, TYPES, svg, icon, wordCounts, wordCloud, parseClicks, drawHeatmap, signedUrl } from './questions.js';

// Horizontal bar drawn in SVG so it stays sharp on a projector at any size.
function bar(pct, correct) {
  return svg('svg', { class: 'p-bar', viewBox: '0 0 100 10', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    svg('rect', { x: 0, y: 0, width: 100, height: 10, class: 'p-bar-track' }),
    svg('rect', { x: 0, y: 0, width: Math.max(0, Math.min(100, pct)), height: 10, class: correct ? 'p-bar-fill correct' : 'p-bar-fill' }));
}

export function present({ course, classSession, questions, startIndex = 0, popOut = false, resume = false, onExit }) {
  let exited = false;
  const state = {
    questions: questions.slice(),
    index: startIndex,
    showResults: false,
    asCounts: false,
    showAnswer: false,
    showCloud: false,
    responses: [],      // answers for the current question (no names)
    correct: null,      // correct letter for the current question, if any
    signedIn: null,     // students in the course who have signed in
    imageUrl: null,     // click-on-target image
    imageAspect: 0.6,
    busy: false,
  };

  const overlay = el('div', { class: 'presenter', role: 'dialog', 'aria-label': 'Presenting question' });
  document.body.append(overlay);
  document.body.classList.add('presenting');

  const current = () => state.questions[state.index];

  async function loadQuestionList() {
    const { data } = await supabase.from('questions')
      .select('id, position, prompt, type, options, image_path, max_clicks, is_open, opened_at, closed_at')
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
      supabase.from('responses').select('answer, submitted_at').eq('question_id', q.id),
      q.type === 'multiple_choice'
        ? supabase.from('answer_keys').select('correct_answer').eq('question_id', q.id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    if (current()?.id !== q.id) return; // moved on meanwhile
    state.responses = r.data ?? [];
    state.correct = k.data?.correct_answer ?? null;
    if (q.type === 'click_target' && q.image_path && !state.imageUrl) {
      try {
        const url = await signedUrl('question-images', q.image_path);
        const probe = new Image();
        probe.src = url;
        await probe.decode().catch(() => {});
        if (current()?.id !== q.id) return;
        state.imageUrl = url;
        if (probe.naturalWidth) state.imageAspect = probe.naturalHeight / probe.naturalWidth;
      } catch { /* shown as missing */ }
    }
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
    state.showCloud = false;
    state.responses = [];
    state.correct = null;
    state.imageUrl = null;
    render();
    loadResults().then(render);
  }

  // Takes the question off the screen. The pop-out stays full screen, since
  // something else may be shown next.
  function stop() {
    if (exited) return;
    exited = true;
    clearTimeout(timer);
    clearInterval(poll);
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
    if (event.target.closest?.('input, textarea, select')) return;
    if (event.key === 'Escape' && !popOut && !document.fullscreenElement) exit();
    else if (event.key === 'ArrowRight') go(1);
    else if (event.key === 'ArrowLeft') go(-1);
  }
  document.addEventListener('keydown', onKey);

  // ---------------------------------------------------------------------
  // Body of the screen, by question type
  // ---------------------------------------------------------------------
  function resultRows(items, total, { letters = true } = {}) {
    return el('ol', { class: 'p-options' }, items.map((item) => {
      const pct = total ? (item.n / total) * 100 : 0;
      return el('li', { class: `p-option with-results${letters ? '' : ' no-letter'}${item.correct ? ' correct' : ''}` },
        letters ? el('span', { class: 'p-letter' }, item.letter) : null,
        el('span', { class: 'p-text' }, item.text, item.correct ? el('span', { class: 'p-check', 'aria-label': 'correct answer' }, ' ✓') : null),
        el('span', { class: 'p-chart' }, bar(pct, item.correct)),
        el('span', { class: 'p-value' },
          state.asCounts ? String(item.n) : el('span', {}, String(Math.round(pct)), el('sup', {}, '%'))));
    }));
  }

  function body(q) {
    const total = state.responses.length;
    const results = state.showResults;

    if (q.type === 'multiple_choice') {
      if (!results) {
        return el('ol', { class: 'p-options' }, q.options.map((text, i) => el('li', { class: 'p-option' },
          el('span', { class: 'p-letter' }, LETTERS[i]), el('span', { class: 'p-text' }, text))));
      }
      const counts = {};
      for (const r of state.responses) counts[r.answer] = (counts[r.answer] ?? 0) + 1;
      const reveal = state.showAnswer && state.correct;
      return resultRows(q.options.map((text, i) => ({
        letter: LETTERS[i], text, n: counts[LETTERS[i]] ?? 0, correct: reveal && LETTERS[i] === state.correct,
      })), total);
    }

    if (q.type === 'word_answer') {
      if (!results) return el('div', { class: 'p-waiting' }, q.is_open ? 'Waiting for responses…' : '');
      const words = wordCounts(state.responses.map((r) => r.answer));
      if (!words.length) return el('div', { class: 'p-waiting' }, 'No responses yet');
      if (state.showCloud) return el('div', { class: 'p-cloud' }, wordCloud(words));
      return resultRows(words.slice(0, 12).map((w) => ({ text: w.word, n: w.count })), total, { letters: false });
    }

    if (q.type === 'discussion') {
      // Replies appear live as students send them (no need to press Responses).
      if (!total) return el('div', { class: 'p-waiting' }, q.is_open ? 'Waiting for responses…' : 'No replies yet');
      const sorted = state.responses.slice().sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
      return el('div', { class: 'p-replies' }, sorted.map((r) => el('div', { class: 'p-reply' },
        el('div', { class: 'who' }, 'Student'),
        el('div', { class: 'what' }, r.answer))));
    }

    if (q.type === 'click_target') {
      if (!state.imageUrl) return el('div', { class: 'p-waiting' }, 'Loading image…');
      const img = el('img', { src: state.imageUrl, alt: '' });
      const canvas = el('canvas');
      if (results) {
        drawHeatmap(canvas, state.responses.flatMap((r) => parseClicks(r.answer)), state.imageAspect);
      }
      return el('div', { class: 'p-target' }, el('div', { class: 'p-target-inner' }, img, results ? canvas : null));
    }

    if (q.type === 'file_upload') {
      return el('div', { class: 'p-upload' },
        icon('cloud'),
        results
          ? [el('strong', {}, String(total)), `file${total === 1 ? '' : 's'} turned in. Review them on the instructor page.`]
          : 'Students upload a photo or PDF from their phone.');
    }
    return null;
  }

  function render() {
    if (exited) return;
    const q = current();
    if (!q) { exit(); return; }

    const total = state.responses.length;
    const notStarted = !q.opened_at && !q.is_open;
    const stage = state.showResults ? 'responses' : q.is_open ? 'open' : 'closed';

    const stageButton = (key, label, onClick, disabled = false) => el('button', {
      type: 'button',
      class: `p-stage${!notStarted && stage === key ? ' active' : ''}`,
      'aria-pressed': !notStarted && stage === key ? 'true' : 'false',
      disabled: disabled || state.busy,
      onClick,
    }, label);

    const progressPct = state.signedIn ? Math.min(100, (total / state.signedIn) * 100) : 0;
    const top = el('div', { class: 'p-top' },
      el('span', { class: 'p-count-label' }, `Question ${state.index + 1} of ${state.questions.length} · ${TYPES[q.type]?.label ?? ''}`),
      q.type === 'multiple_choice'
        ? el('span', { class: `badge ${state.correct ? 'correct' : ''}` }, state.correct ? 'Has a correct answer' : 'No correct answer')
        : null,
      fullscreenButton({ popOut }),
      el('button', { type: 'button', class: 'p-icon', title: popOut ? 'Close this window' : 'Exit (Esc)', 'aria-label': 'Exit presenting', onClick: () => exit('close') }, '×'));

    const nav = el('div', { class: 'p-nav' },
      el('button', { type: 'button', class: 'p-icon', 'aria-label': 'Previous question', disabled: state.index === 0, onClick: () => go(-1) }, '‹'),
      el('button', { type: 'button', class: 'p-icon', 'aria-label': 'Next question', disabled: state.index >= state.questions.length - 1, onClick: () => go(1) }, '›'));

    if (notStarted) {
      overlay.replaceChildren(
        top,
        el('div', { class: 'p-start' },
          el('div', { class: 'p-hint' }, 'Start the question to begin collecting responses'),
          el('h1', { class: 'p-prompt' }, q.prompt),
          el('div', { class: 'p-start-actions' },
            el('button', { type: 'button', disabled: state.busy, onClick: () => setOpen(true) }, '› Start question'),
            state.index < state.questions.length - 1
              ? el('button', { type: 'button', class: 'secondary', onClick: () => go(1) }, '» Skip')
              : null)),
        el('div', { class: 'p-bottom' }, el('div', { class: 'p-controls' }, nav)),
      );
      return;
    }

    const toggles = [];
    if (state.showResults && (q.type === 'multiple_choice' || (q.type === 'word_answer' && !state.showCloud))) {
      toggles.push(el('button', { type: 'button', class: 'p-link', onClick: () => { state.asCounts = !state.asCounts; render(); } },
        state.asCounts ? 'Show percentages' : 'Show counts'));
    }
    if (state.showResults && q.type === 'word_answer') {
      toggles.push(el('button', { type: 'button', class: 'p-link', onClick: () => { state.showCloud = !state.showCloud; render(); } },
        state.showCloud ? 'Show list' : 'Show word cloud'));
    }
    if (state.showResults && q.type === 'multiple_choice' && state.correct) {
      toggles.push(el('button', { type: 'button', class: 'p-link', onClick: () => { state.showAnswer = !state.showAnswer; render(); } },
        state.showAnswer ? 'Hide correct answer' : 'Show correct answer'));
    }

    overlay.replaceChildren(
      top,
      el('h1', { class: 'p-prompt' }, q.prompt),
      el('div', { class: 'p-body' }, body(q)),
      el('div', { class: 'p-bottom' },
        el('div', { class: 'p-progress' },
          el('span', { class: 'p-answered' },
            el('strong', {}, String(total)),
            state.signedIn ? ` / ${state.signedIn} answered` : ' answered'),
          el('div', { class: 'p-track' }, el('div', { class: 'p-fill', style: `width:${progressPct}%` }))),
        el('div', { class: 'p-controls' },
          nav,
          el('div', { class: 'p-stages' },
            stageButton('open', q.is_open ? 'Open' : 'Reopen', () => { state.showResults = false; if (!q.is_open) setOpen(true); else render(); }),
            stageButton('closed', 'Closed', () => { state.showResults = false; if (q.is_open) setOpen(false); else render(); }),
            stageButton('responses', 'Responses', () => {
              state.showResults = true;
              // Showing results ends the question, except discussions, which
              // keep collecting replies while they're on screen.
              if (q.is_open && q.type !== 'discussion') setOpen(false); else render();
            })),
          el('div', { class: 'p-options-toggles' }, toggles))),
    );
  }

  // Over the dashboard, fill the screen right away (allowed only during the
  // click that started presenting). The pop-out has a button for it.
  if (!popOut) document.documentElement.requestFullscreen?.().catch(() => {});
  render();
  // Presenting a question that was already asked opens it again.
  const first = current();
  if (first?.opened_at && !first.is_open && !resume) setOpen(true); else refresh();

  return { stop };
}
