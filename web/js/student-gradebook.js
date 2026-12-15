// Student Gradebook tab: every question asked in this course so far, grouped
// by class day, with the student's answer. Participation counts every
// question answered; "correct" counts closed multiple-choice questions that
// have a correct answer. (Attendance joins this in build step 7.)
import { supabase, el, setChildren, illustration } from './common.js';
import { TYPES, icon } from './questions.js';
import { describeAnswer } from './student-classroom.js';

export function gradebookView({ course, container }) {
  let stopped = false;
  container.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));

  async function refresh() {
    if (stopped) return;
    const { data: questions, error } = await supabase.from('questions')
      .select('id, prompt, type, options, is_open, opened_at, closed_at, class_sessions!inner(course_id, session_date)')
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
    const [mine, keys] = await Promise.all([
      supabase.from('responses').select('question_id, answer').eq('student_id', course.rosterId).in('question_id', ids),
      supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
    ]);
    if (stopped) return;
    const answerOf = new Map((mine.data ?? []).map((r) => [r.question_id, r.answer]));
    const keyOf = new Map((keys.data ?? []).map((k) => [k.question_id, k.correct_answer]));

    const answered = questions.filter((q) => answerOf.has(q.id)).length;
    const graded = questions.filter((q) => q.type === 'multiple_choice' && !q.is_open && keyOf.has(q.id));
    const right = graded.filter((q) => answerOf.get(q.id) === keyOf.get(q.id)).length;

    const byDay = new Map();
    for (const q of questions) {
      const day = q.class_sessions.session_date;
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(q);
    }

    setChildren(container,
      el('div', { class: 'summary' },
        el('div', {}, el('div', { class: 'label' }, 'Participation'),
          el('div', { class: 'value' }, String(answered), el('span', {}, ` / ${questions.length}`))),
        el('div', {}, el('div', { class: 'label' }, 'Correct answers'),
          graded.length
            ? el('div', { class: 'value' }, String(right), el('span', {}, ` / ${graded.length}`))
            : el('div', { class: 'value' }, el('span', {}, '—')))),
      el('div', { class: 'list' },
        [...byDay.entries()].flatMap(([day, qs]) => [
          el('div', { class: 'list-date' },
            new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
          ...qs.map((q) => row(q, answerOf.has(q.id) ? answerOf.get(q.id) : null, keyOf.get(q.id) ?? null)),
        ])),
    );
  }

  function row(q, mine, correct) {
    let sub = mine === null ? (q.is_open ? 'Open now: answer it on the Classroom tab' : 'Not answered')
      : `Your answer: ${describeAnswer(q, mine)}`;
    let score;
    if (q.type === 'multiple_choice' && correct && !q.is_open) {
      const ok = mine === correct;
      score = el('span', { class: `score${ok ? ' right' : ''}` }, ok ? '1/1 ✓' : '0/1');
      if (!ok && mine !== null) sub += ` · Correct: ${describeAnswer(q, correct)}`;
    } else {
      score = mine !== null ? el('span', { class: 'score right' }, '✓') : el('span', { class: 'score muted' }, '—');
    }
    return el('div', { class: 'list-row' },
      el('span', { class: 'icon' }, icon(TYPES[q.type]?.icon ?? 'list')),
      el('div', { class: 'main' }, el('div', { class: 'title' }, q.prompt), el('div', { class: 'sub' }, sub)),
      score);
  }

  refresh();
  return { refresh, stop() { stopped = true; } };
}
