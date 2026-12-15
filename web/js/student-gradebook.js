// Student Gradebook tab: every question asked in this course so far, grouped
// by class day, with the student's answer and points. Each question is worth
// participation points for answering, plus correctness points when it has a
// correct answer; the instructor can also set a score by hand.
// (Attendance joins this in build step 7.)
import { supabase, el, setChildren, illustration } from './common.js';
import { TYPES, icon, isCorrect, hasCorrectAnswer, maxPoints, scoreFor, formatPoints } from './questions.js';
import { describeAnswer } from './student-classroom.js';

export function gradebookView({ course, container }) {
  let stopped = false;
  container.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));

  async function refresh() {
    if (stopped) return;
    const { data: questions, error } = await supabase.from('questions')
      .select('id, prompt, type, options, is_open, opened_at, closed_at, participation_points, correctness_points, class_sessions!inner(course_id, session_date, title)')
      .eq('class_sessions.course_id', course.id)
      .not('opened_at', 'is', null)
      .order('opened_at', { ascending: false });
    if (stopped) return;
    if (error) { setChildren(container, el('p', { class: 'message error' }, error.message)); return; }

    if (!questions.length) {
      setChildren(container, el('div', { class: 'card empty' },
        illustration('gradebook-empty'),
        el('h2', {}, 'Nothing here yet'),
        el('p', {}, 'Questions you answer in class will show up here, with your answers.')));
      return;
    }

    const ids = questions.map((q) => q.id);
    const [mine, keys, overrides] = await Promise.all([
      supabase.from('responses').select('question_id, answer').eq('student_id', course.rosterId).in('question_id', ids),
      supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
      supabase.from('score_overrides').select('question_id, points').eq('student_id', course.rosterId).in('question_id', ids),
    ]);
    if (stopped) return;
    const answerOf = new Map((mine.data ?? []).map((r) => [r.question_id, r.answer]));
    const keyOf = new Map((keys.data ?? []).map((k) => [k.question_id, k.correct_answer]));
    const overrideOf = new Map((overrides.data ?? []).map((o) => [o.question_id, o.points]));

    // Points count once a question has closed.
    const closed = questions.filter((q) => !q.is_open);
    let earned = 0;
    let possible = 0;
    for (const q of closed) {
      earned += scoreFor(q, answerOf.get(q.id) ?? null, keyOf.get(q.id) ?? null, overrideOf.get(q.id));
      possible += maxPoints(q, keyOf.get(q.id) ?? null);
    }
    const answered = questions.filter((q) => answerOf.has(q.id)).length;

    const byDay = new Map();
    for (const q of questions) {
      const day = q.class_sessions.session_date;
      if (!byDay.has(day)) byDay.set(day, { title: q.class_sessions.title, qs: [] });
      byDay.get(day).qs.push(q);
    }

    setChildren(container,
      el('div', { class: 'summary' },
        el('div', {}, el('div', { class: 'label' }, 'Points'),
          possible
            ? el('div', { class: 'value' }, formatPoints(earned), el('span', {}, ` / ${formatPoints(possible)}`))
            : el('div', { class: 'value' }, el('span', {}, '—'))),
        el('div', {}, el('div', { class: 'label' }, 'Answered'),
          el('div', { class: 'value' }, String(answered), el('span', {}, ` / ${questions.length}`)))),
      el('div', { class: 'list' },
        [...byDay.entries()].flatMap(([day, { title, qs }]) => [
          el('div', { class: 'list-date' },
            new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
            title ? ` · ${title}` : ''),
          ...qs.map((q) => row(q, answerOf.has(q.id) ? answerOf.get(q.id) : null, keyOf.get(q.id) ?? null, overrideOf.get(q.id))),
        ])),
    );
  }

  function row(q, mine, key, override) {
    let sub = mine === null ? (q.is_open ? 'Open now: answer it on the Classroom tab' : 'Not answered')
      : `Your answer: ${describeAnswer(q, mine)}`;
    let score;
    if (q.is_open) {
      score = el('span', { class: 'score muted' }, 'Open');
    } else {
      const got = scoreFor(q, mine, key, override);
      const max = maxPoints(q, key);
      const full = got >= max && max > 0;
      score = el('span', { class: `score${full ? ' right' : ''}` }, `${formatPoints(got)}/${formatPoints(max)}${full ? ' ✓' : ''}`);
      if (hasCorrectAnswer(q, key) && mine !== null && !isCorrect(q, mine, key)) {
        sub += ` · Correct: ${q.type === 'word_answer' ? key.split('\n')[0] : describeAnswer(q, key)}`;
      }
    }
    return el('div', { class: 'list-row' },
      el('span', { class: 'icon' }, icon(TYPES[q.type]?.icon ?? 'list')),
      el('div', { class: 'main' }, el('div', { class: 'title' }, q.prompt), el('div', { class: 'sub' }, sub)),
      score);
  }

  refresh();
  return { refresh, stop() { stopped = true; } };
}
