// Instructor Gradebook tab, modeled on Top Hat's gradebook: one row per
// student, one column per class day (click a day to see its questions), the
// class average on top. Click a question's score to change it by hand.
// Only in-class points live here (answering + correct answers); the FERPA
// approval depends on storing no other grades. Attendance shows as days
// present and earns no points.
// "Export for Canvas" writes one class day's points as one Canvas column,
// named after the day; the header is saved on the day so every upload of
// that day updates the same Canvas assignment.
import { supabase, el, setChildren, showMessage } from './common.js';
import { TYPES, icon, fetchAll, maxPoints, scoreFor, formatPoints } from './questions.js';
import { dayLabel, sessionName } from './instructor-content.js';
import { parseCanvasGradebook, columnName, columnId, matchSavedColumn, downloadCsvFile } from './canvas-csv.js';

const KEYED_TYPES = ['multiple_choice', 'word_answer'];
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// A class day's Canvas column name: "Jan 22: Attraction". Fixed format (no
// year, no locale) so the same day always gets the same name.
export function defaultColumn(s) {
  const d = new Date(`${s.session_date}T12:00:00`);
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${day}${s.title ? `: ${s.title.replace(/[\r\n]+/g, ' ').trim()}` : ''}`;
}

// Link every class day already exported (but not yet linked) whose column
// is in a Canvas export, now with the assignment's ID. Days never exported
// aren't matched by name, so an unrelated Canvas assignment that happens to
// be called "Jan 22" is never picked up. days: rows with id, canvas_column;
// updated in place. Returns the days linked.
export async function linkDays(days, assignments) {
  const linked = [];
  for (const s of days) {
    if (!s.canvas_column) continue;
    const match = matchSavedColumn(s.canvas_column, assignments);
    if (!match) continue;
    const { error } = await supabase.from('class_sessions').update({ canvas_column: match.header }).eq('id', s.id);
    if (error) throw error;
    s.canvas_column = match.header;
    linked.push(s);
  }
  return linked;
}

export function gradebookView({ course, container }) {
  let stopped = false;
  const state = {
    sessions: [], questions: [], roster: [],
    keys: new Map(), answers: new Map(), overrides: new Map(), // answers/overrides keyed `${qid}|${studentId}`
    attendance: new Map(), // `${sessionId}|${studentId}` -> location_status
    expanded: new Set(), search: '', sort: { col: 'name', dir: 1 }, loaded: false,
  };
  const k = (qid, sid) => `${qid}|${sid}`;

  const summary = el('div', { class: 'gb-summary' }, el('span', { class: 'muted' }, 'Loading…'));
  const tableSlot = el('div', { class: 'gb-wrap' });
  const exportSlot = el('div');
  let exportDay = null; // class day picked in the export panel
  let exportNote = null; // a message to show once, after the panel redraws
  const exportButton = el('button', { type: 'button', 'aria-expanded': 'false', onClick: () => showExport(!exportSlot.firstChild) },
    icon('download'), 'Export for Canvas');
  const searchInput = el('input', {
    type: 'search', class: 'search', placeholder: 'Search for a student', 'aria-label': 'Search for a student',
    onInput: (e) => { state.search = e.target.value.trim().toLowerCase(); draw(); },
  });
  setChildren(container, el('div', { class: 'i-page gb-page' },
    el('div', { class: 'gb-toolbar' },
      el('div', { class: 'search-wrap' }, icon('search'), searchInput),
      summary,
      el('div', { class: 'toolbar' },
        el('button', { type: 'button', class: 'secondary', onClick: () => load() }, '↻ Refresh'),
        el('button', { type: 'button', class: 'secondary', onClick: downloadCsv, title: 'Every class day\'s points, for your own records' },
          icon('download'), 'Spreadsheet'),
        exportButton)),
    exportSlot,
    tableSlot,
    el('p', { class: 'small' },
      'Each question is worth its points for answering, plus its points for a correct answer when it has one. ',
      'Open questions count once they close. Click a score to change it; clear it to go back to the automatic score. ',
      'Attendance shows days present (⚑ = location not confirmed, still present) and adds no points. ',
      'Only in-class points are kept here; exams and other grades stay in Canvas.')));

  // ---------------------------------------------------------------- loading
  async function load() {
    try {
      const [s, r] = await Promise.all([
        supabase.from('class_sessions').select('id, session_date, title, attendance_opens_at, canvas_column').eq('course_id', course.id)
          .order('session_date', { ascending: false }),
        supabase.from('roster').select('id, name, canvas_user_id, sis_user_id, sis_login_id, section').eq('course_id', course.id).order('name'),
      ]);
      if (s.error || r.error) throw s.error || r.error;
      const questions = await fetchAll(() => supabase.from('questions')
        .select('id, session_id, position, prompt, type, options, is_open, opened_at, participation_points, correctness_points, created_at, class_sessions!inner(course_id)')
        .eq('class_sessions.course_id', course.id)
        .not('opened_at', 'is', null)
        .order('position').order('created_at'));

      const keys = new Map();
      const answers = new Map();
      const overrides = new Map();
      for (const ids of chunk(questions.map((q) => q.id), 60)) {
        const keyed = questions.filter((q) => ids.includes(q.id) && KEYED_TYPES.includes(q.type)).map((q) => q.id);
        const other = ids.filter((id) => !keyed.includes(id));
        const [kk, ra, rb, oo] = await Promise.all([
          supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
          keyed.length ? fetchAll(() => supabase.from('responses').select('question_id, student_id, answer').in('question_id', keyed)) : [],
          other.length ? fetchAll(() => supabase.from('responses').select('question_id, student_id').in('question_id', other)) : [],
          supabase.from('score_overrides').select('question_id, student_id, points').in('question_id', ids),
        ]);
        if (kk.error || oo.error) throw kk.error || oo.error;
        for (const x of kk.data) keys.set(x.question_id, x.correct_answer);
        for (const x of ra) answers.set(k(x.question_id, x.student_id), x.answer);
        for (const x of rb) answers.set(k(x.question_id, x.student_id), '');
        for (const x of oo.data) overrides.set(k(x.question_id, x.student_id), Number(x.points));
      }
      const att = await fetchAll(() => supabase.from('attendance')
        .select('session_id, student_id, location_status, class_sessions!inner(course_id)')
        .eq('class_sessions.course_id', course.id));
      const attendance = new Map(att.map((a) => [k(a.session_id, a.student_id), a.location_status]));
      if (stopped) return;
      const asked = new Set(questions.map((q) => q.session_id));
      Object.assign(state, {
        sessions: s.data.filter((x) => asked.has(x.id) || x.attendance_opens_at),
        questions: questions.map(({ class_sessions: _, ...q }) => q),
        roster: r.data, keys, answers, overrides, attendance,
      });
      if (!state.loaded && state.sessions[0]) state.expanded.add(state.sessions[0].id);
      state.loaded = true;
      draw();
      if (exportSlot.firstChild) drawExport();
    } catch (error) {
      if (!stopped) showMessage(tableSlot, error.message, 'error');
    }
  }

  // ---------------------------------------------------------------- scoring
  const counted = (q) => !q.is_open;
  const qMax = (q) => maxPoints(q, state.keys.get(q.id) ?? null);
  function qScore(q, sid) {
    const key = k(q.id, sid);
    return scoreFor(q, state.answers.has(key) ? state.answers.get(key) : null, state.keys.get(q.id) ?? null, state.overrides.get(key));
  }
  const questionsOf = (sessionId) => state.questions.filter((q) => q.session_id === sessionId);
  function sum(qs, sid) {
    let got = 0;
    let max = 0;
    for (const q of qs) {
      if (!counted(q)) continue;
      got += qScore(q, sid);
      max += qMax(q);
    }
    return { got, max };
  }

  // Attendance: days it was taken, and whether a student was there.
  const attDays = () => state.sessions.filter((s) => s.attendance_opens_at);
  const attStatus = (sessionId, sid) => state.attendance.get(k(sessionId, sid)) ?? null;

  // Columns, left to right: total, attendance, then each class day (newest
  // first), with the day's attendance and questions after it when expanded.
  function columns() {
    const cols = [{ kind: 'total', id: 'total', qs: state.questions }, { kind: 'att', id: 'att' }];
    for (const s of state.sessions) {
      const qs = questionsOf(s.id);
      cols.push({ kind: 'day', id: s.id, s, qs });
      if (state.expanded.has(s.id)) {
        if (s.attendance_opens_at) cols.push({ kind: 'dayatt', id: `att-${s.id}`, s });
        qs.forEach((q, i) => cols.push({ kind: 'q', id: q.id, q, n: i + 1, s }));
      }
    }
    return cols;
  }
  function cellValue(col, sid) {
    if (col.kind === 'q') return counted(col.q) ? { got: qScore(col.q, sid), max: qMax(col.q) } : null;
    if (col.kind === 'att') {
      const days = attDays();
      return days.length ? { got: days.filter((s) => attStatus(s.id, sid)).length, max: days.length } : null;
    }
    if (col.kind === 'dayatt') return { got: attStatus(col.s.id, sid) ? 1 : 0, max: 1 };
    return sum(col.qs, sid);
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    if (!state.loaded) return;
    const roster = state.roster;
    const cols = columns();
    const total = cols[0];
    const graded = state.questions.filter(counted);

    // Class average
    const avgOf = (col) => {
      if (!roster.length) return null;
      let got = 0;
      let max = 0;
      for (const r of roster) {
        const v = cellValue(col, r.id);
        if (!v) return null;
        got += v.got;
        max = v.max;
      }
      return { got: got / roster.length, max };
    };
    const totalAvg = avgOf(total);
    setChildren(summary,
      el('div', {}, 'Class average: ', el('strong', {},
        totalAvg && totalAvg.max ? `${formatPoints(totalAvg.got)} / ${formatPoints(totalAvg.max)}` : '—')),
      el('div', { class: 'muted' }, `Based on ${graded.length} closed question${graded.length === 1 ? '' : 's'} · ${roster.length} students`,
        attDays().length ? ` · attendance taken ${attDays().length} day${attDays().length === 1 ? '' : 's'}` : ''));

    if (!roster.length) {
      setChildren(tableSlot, el('p', { class: 'muted pad' }, 'No students on the roster yet. Import them on the Students tab.'));
      return;
    }
    if (!state.sessions.length) {
      setChildren(tableSlot, el('p', { class: 'muted pad' }, 'No questions asked yet. Scores show up here once you start questions or take attendance in class.'));
      return;
    }

    // Rows: filter and sort
    const sortCol = cols.find((c) => c.id === state.sort.col);
    const rows = roster
      .filter((r) => !state.search || r.name.toLowerCase().includes(state.search))
      .map((r) => ({ r, sortValue: sortCol ? (cellValue(sortCol, r.id)?.got ?? -1) : r.name.toLowerCase() }))
      .sort((a, b) => {
        const x = a.sortValue;
        const y = b.sortValue;
        return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir || a.r.name.localeCompare(b.r.name);
      })
      .map((x) => x.r);

    const sortButton = (col, label, extra = null) => el('button', {
      type: 'button', class: `th-sort${state.sort.col === col ? ' active' : ''}`,
      onClick() { state.sort = { col, dir: state.sort.col === col ? -state.sort.dir : (col === 'name' ? 1 : -1) }; draw(); },
    }, extra, label, state.sort.col === col ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : '');

    const head1 = el('tr', {},
      el('th', { class: 'sticky-col name-col', rowspan: '2' }, sortButton('name', 'Student name')),
      el('th', { class: 'group total-col', rowspan: '2' }, sortButton('total', 'Total')),
      el('th', { class: 'group att-col', rowspan: '2' }, sortButton('att', 'Attendance')),
      state.sessions.map((s) => {
        const open = state.expanded.has(s.id);
        const span = open ? questionsOf(s.id).length + 1 + (s.attendance_opens_at ? 1 : 0) : 1;
        return el('th', { class: `group${open ? ' open' : ''}`, colspan: String(span) },
          el('button', {
            type: 'button', class: `twisty-label${open ? ' open' : ''}`, 'aria-expanded': String(open),
            onClick() { if (open) state.expanded.delete(s.id); else state.expanded.add(s.id); draw(); },
          }, el('span', { class: 'twisty-icon' }, icon('chevron')), el('span', { class: 'tree-icon' }, icon('folder')),
          `${dayLabel(s.session_date)}${s.title ? `: ${s.title}` : ''}`));
      }));
    const head2 = el('tr', {}, cols.slice(2).map((c) => (c.kind === 'day'
      ? el('th', { class: 'sub day-col' }, sortButton(c.id, 'Day total'))
      : c.kind === 'dayatt'
      ? el('th', { class: 'sub q-col' }, sortButton(c.id, 'Attendance', el('span', { class: 'q-icon' }, icon('attendance'))))
      : el('th', { class: 'sub q-col', title: c.q.prompt },
          sortButton(c.id, `${c.n}. ${c.q.prompt}`, el('span', { class: 'q-icon' }, icon(TYPES[c.q.type]?.icon ?? 'list'))),
          c.q.is_open ? el('span', { class: 'live-dot', title: 'Open now' }) : null))));

    const avgRow = el('tr', { class: 'avg-row' },
      el('th', { class: 'sticky-col name-col', scope: 'row' }, 'Class average'),
      cols.map((c) => {
        const a = avgOf(c);
        if (!a || !a.max) return el('td', { class: `num ${c.kind}-cell` }, el('span', { class: 'muted' }, c.kind === 'q' && c.q.is_open ? 'Open' : '—'));
        const pct = Math.round((a.got / a.max) * 100);
        if (c.kind === 'dayatt') {
          return el('td', { class: 'num q-cell' },
            el('div', {}, el('strong', {}, String(roster.filter((r) => attStatus(c.s.id, r.id)).length)), el('span', { class: 'muted' }, ' here')),
            el('div', { class: `meter${pct < 60 ? ' low' : ''}` }, el('span', { style: `width:${pct}%` })));
        }
        return el('td', { class: `num ${c.kind}-cell` },
          el('div', {}, el('strong', {}, formatPoints(a.got)), el('span', { class: 'muted' }, ` / ${formatPoints(a.max)}`)),
          el('div', { class: `meter${pct < 60 ? ' low' : ''}` }, el('span', { style: `width:${pct}%` })));
      }));

    const body = rows.map((r) => el('tr', {},
      el('th', { class: 'sticky-col name-col', scope: 'row' }, r.name),
      cols.map((c) => {
        const v = cellValue(c, r.id);
        if (c.kind === 'q') return questionCell(c.q, r, v);
        if (c.kind === 'dayatt') return attendanceCell(c.s, r);
        if (!v || !v.max) return el('td', { class: `num ${c.kind}-cell` }, el('span', { class: 'muted' }, '—'));
        const pct = Math.round((v.got / v.max) * 100);
        return el('td', { class: `num ${c.kind}-cell${v.got === 0 ? ' zero' : ''}` },
          el('strong', {}, formatPoints(v.got)), el('span', { class: 'muted' }, ` / ${formatPoints(v.max)}`),
          c.kind === 'total' ? el('span', { class: 'pct' }, ` ${pct}%`) : null);
      })));

    const scrollLeft = tableSlot.querySelector('.gb-scroll')?.scrollLeft ?? 0;
    const scrollTop = tableSlot.querySelector('.gb-scroll')?.scrollTop ?? 0;
    const scroller = el('div', { class: 'gb-scroll' }, el('table', { class: 'gb-table' },
      el('thead', {}, head1, head2, avgRow),
      el('tbody', {}, body)));
    setChildren(tableSlot, scroller, rows.length ? null : el('p', { class: 'muted pad' }, 'No students match.'));
    scroller.scrollLeft = scrollLeft;
    scroller.scrollTop = scrollTop;
  }

  function attendanceCell(s, r) {
    const status = attStatus(s.id, r.id);
    if (!status) return el('td', { class: 'num q-cell zero', title: `${r.name}: absent` }, el('span', { class: 'muted' }, 'Absent'));
    const flagged = status === 'unverified' || status === 'failed';
    return el('td', {
      class: 'num q-cell',
      title: `${r.name}: present${flagged ? ', location not confirmed' : status === 'manual' ? ', marked by you' : ''}. Change it on the Content tab.`,
    }, flagged ? el('span', { class: 'flag-text' }, '⚑') : '✓');
  }

  function questionCell(q, r, v) {
    const key = k(q.id, r.id);
    const answered = state.answers.has(key);
    const overridden = state.overrides.has(key);
    const td = el('td', { class: `num q-cell${v && v.got === 0 ? ' zero' : ''}${overridden ? ' edited' : ''}` });
    if (!v) {
      td.append(el('span', { class: 'muted' }, answered ? 'answered' : '—'));
      return td;
    }
    const show = () => setChildren(td,
      el('button', {
        type: 'button', class: 'cell-button',
        title: `${r.name}: ${overridden ? 'score you set by hand' : answered ? 'answered' : 'did not answer'}. Click to change.`,
        onClick: edit,
      }, answered || overridden ? formatPoints(v.got) : '–', el('span', { class: 'muted' }, ` / ${formatPoints(v.max)}`)));
    function edit() {
      const input = el('input', {
        type: 'number', min: '0', step: 'any', class: 'score-input', value: formatPoints(v.got),
        'aria-label': `Score for ${r.name}`,
      });
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (!save || input.value.trim() === formatPoints(v.got)) { show(); return; }
        const raw = input.value.trim();
        let error;
        if (raw === '') {
          ({ error } = await supabase.from('score_overrides').delete().eq('question_id', q.id).eq('student_id', r.id));
          if (!error) state.overrides.delete(key);
        } else {
          const points = Number(raw);
          if (!(points >= 0)) { show(); return; }
          ({ error } = await supabase.from('score_overrides').upsert(
            { question_id: q.id, student_id: r.id, points, updated_at: new Date().toISOString() },
            { onConflict: 'question_id,student_id' }));
          if (!error) state.overrides.set(key, points);
        }
        if (error) { alert(error.message); show(); return; }
        draw();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      setChildren(td, input);
      input.focus();
      input.select();
    }
    show();
    return td;
  }

  // ------------------------------------------------------------------- CSV
  const fileDate = () => new Date().toLocaleDateString('en-CA');
  const idCells = (r) => [r.name, r.canvas_user_id, r.sis_user_id ?? '', r.sis_login_id ?? '', r.section ?? ''];

  // Every class day's points, for Ross's own records (not for Canvas).
  function downloadCsv() {
    if (!state.loaded) return;
    const days = state.sessions.slice().reverse(); // oldest first in the file
    const header = ['Student', 'ID', 'SIS User ID', 'SIS Login ID', 'Section',
      ...days.map((s) => {
        const { max } = sum(questionsOf(s.id), null);
        return `${s.session_date}${s.title ? ` ${s.title}` : ''} (out of ${formatPoints(max)})`;
      }),
      `Total (out of ${formatPoints(sum(state.questions, null).max)})`,
      ...(attDays().length ? [`Attendance (days present out of ${attDays().length})`] : [])];
    const rows = state.roster.map((r) => [...idCells(r),
      ...days.map((s) => formatPoints(sum(questionsOf(s.id), r.id).got)),
      formatPoints(sum(state.questions, r.id).got),
      ...(attDays().length ? [cellValue({ kind: 'att' }, r.id).got] : [])]);
    downloadCsvFile([header, ...rows], `${course.name} ${course.term} Monocle points ${fileDate()}.csv`);
  }

  // ------------------------------------------------------ Export for Canvas
  // One class day per file: that day's raw points (closed questions; no
  // answer = 0) in one column named after the day, plus a "Points Possible"
  // row so Canvas fills in the points when it creates the assignment.
  function showExport(open) {
    exportButton.setAttribute('aria-expanded', String(open));
    if (open) drawExport(); else exportSlot.replaceChildren();
  }

  const closedIn = (s) => questionsOf(s.id).filter(counted);
  const headerOf = (s) => s.canvas_column ?? defaultColumn(s);

  async function saveHeader(s, header, message) {
    const value = header.trim();
    if (!value || /[\r\n]/.test(value)) { showMessage(message, 'Type a column name.', 'error'); return false; }
    const { error } = await supabase.from('class_sessions').update({ canvas_column: value }).eq('id', s.id);
    if (error) { showMessage(message, error.message, 'error'); return false; }
    s.canvas_column = value;
    return true;
  }

  function drawExport() {
    if (!state.loaded) { setChildren(exportSlot, el('div', { class: 'card' }, el('p', { class: 'muted' }, 'Loading…'))); return; }
    const message = el('div');
    if (exportNote) { showMessage(message, exportNote, 'ok'); exportNote = null; }
    const days = state.sessions.filter((s) => closedIn(s).length); // newest first
    const head = el('div', { class: 'card-head-row' },
      el('h3', {}, 'Export a class day for Canvas'),
      el('button', { type: 'button', class: 'quiet small-button', onClick: () => showExport(false) }, 'Close'));
    if (!days.length) {
      setChildren(exportSlot, el('div', { class: 'card canvas-export' }, head,
        el('p', { class: 'muted' }, 'Nothing to export until a question has closed.')));
      return;
    }
    if (!days.some((s) => s.id === exportDay)) exportDay = days[0].id;
    const s = days.find((d) => d.id === exportDay);
    const header = headerOf(s);
    const linkedId = columnId(header);
    const graded = closedIn(s);
    const openCount = questionsOf(s.id).length - graded.length;
    const possible = formatPoints(sum(graded, null).max);

    const daySelect = el('select', { id: 'canvas-day', onChange(e) { exportDay = e.target.value; drawExport(); } },
      days.map((d) => el('option', { value: d.id, selected: d.id === s.id },
        `${sessionName(d)}${columnId(headerOf(d)) ? '  ✓ linked' : d.canvas_column ? '  · exported' : ''}`)));

    // Column name, editable by hand.
    const input = el('input', { type: 'text', id: 'canvas-column', value: header, maxlength: '255', class: 'canvas-column-input' });
    const save = el('button', { type: 'button', class: 'secondary', hidden: true,
      async onClick() { if (await saveHeader(s, input.value, message)) drawExport(); } }, 'Save');
    input.addEventListener('input', () => { save.hidden = input.value.trim() === header; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });

    // Link: read assignment IDs from a fresh Canvas export. Every day whose
    // column Canvas now has is linked at once; this day can also be pointed
    // at any assignment by hand.
    const pickSlot = el('div');
    const fileInput = el('input', { type: 'file', id: 'canvas-link-file', accept: '.csv,text/csv' });
    fileInput.addEventListener('change', async () => {
      pickSlot.replaceChildren();
      const file = fileInput.files[0];
      if (!file) return;
      let assignments;
      try {
        ({ assignments } = parseCanvasGradebook(await file.text()));
      } catch (err) { showMessage(pickSlot, err.message, 'error'); return; }
      if (!assignments.length) { showMessage(pickSlot, 'No assignment columns found in this file.', 'error'); return; }
      let linked;
      try { linked = await linkDays(state.sessions, assignments); } catch (err) { showMessage(pickSlot, err.message, 'error'); return; }
      if (columnId(headerOf(s))) {
        exportNote = linked.length
          ? `Linked ${linked.length} class day${linked.length === 1 ? '' : 's'} to ${linked.length === 1 ? 'its' : 'their'} Canvas assignment${linked.length === 1 ? '' : 's'}.`
          : 'This day was already linked.';
        drawExport();
        return;
      }
      const want = columnName(header).toLowerCase();
      const select = el('select', { id: 'canvas-link-pick', 'aria-label': 'Canvas assignment' },
        assignments.map((a) => el('option', { value: a.header, selected: a.name.toLowerCase() === want }, a.header)));
      setChildren(pickSlot,
        linked.length ? el('p', { class: 'message ok' }, `Linked ${linked.length} other class day${linked.length === 1 ? '' : 's'}.`) : null,
        el('p', { class: 'small tight' }, `No column named “${header}” in this file. Choose this day's assignment:`),
        el('div', { class: 'toolbar' }, select,
          el('button', { type: 'button', async onClick() { if (await saveHeader(s, select.value, message)) drawExport(); } }, 'Use this assignment')));
    });

    const steps = linkedId
      ? [
          el('li', {}, 'Download the file below.'),
          el('li', {}, 'In Canvas: Grades › Import, choose the file, check the changes, and upload. It updates the assignment ',
            el('strong', {}, columnName(header)), '.'),
          el('li', {}, 'If you changed this day\'s questions or points since the last upload, also set the assignment\'s points to ',
            el('strong', {}, possible), ' in Canvas; Canvas won\'t take them from the file.'),
        ]
      : [
          el('li', {}, 'Download the file below.'),
          el('li', {}, 'In Canvas: Grades › Import, choose the file. Canvas asks what to do with ', el('strong', {}, `“${header}”`),
            ': choose ', el('strong', {}, 'A new assignment'), ' and check that it\'s worth ', el('strong', {}, possible), ' points.'),
          el('li', {}, 'Later, in Canvas: Grades › Export › Export Entire Gradebook, and choose that file under ',
            el('strong', {}, 'Link to Canvas assignments'), ' here (or import your roster again). Then re-uploading this day updates the same assignment instead of making a new one.'),
        ];

    setChildren(exportSlot, el('div', { class: 'card canvas-export' }, head,
      el('div', { class: 'canvas-export-grid' },
        el('div', {},
          el('label', { for: 'canvas-day' }, 'Class day'),
          daySelect,
          el('p', { class: 'small tight' }, `${formatPoints(sum(graded, null).max)} points possible from ${graded.length} closed question${graded.length === 1 ? '' : 's'}`,
            ` · ${state.roster.length} students. Students who didn't answer get 0.`),
          openCount ? el('p', { class: 'message info' },
            `${openCount} question${openCount === 1 ? ' is' : 's are'} still open on this day and not counted. Close ${openCount === 1 ? 'it' : 'them'} first to include ${openCount === 1 ? 'it' : 'them'}.`) : null,
          el('label', { for: 'canvas-column' }, 'Canvas column'),
          el('div', { class: 'toolbar' }, input, save),
          linkedId
            ? el('p', { class: 'small ok-text' }, `✓ Linked to Canvas assignment ${linkedId}. Each upload of this day updates it.`)
            : el('p', { class: 'small' }, 'Not linked to a Canvas assignment yet.'),
          el('label', { for: 'canvas-link-file' }, 'Link to Canvas assignments'),
          el('p', { class: 'small tight' }, 'Choose a Canvas gradebook export (Grades › Export › Export Entire Gradebook). ',
            'Only its column names are read, never its grades. If your course uses grading periods, create the assignment in Canvas first, then link it here.'),
          fileInput, pickSlot),
        el('div', {},
          el('ol', { class: 'steps' }, steps),
          el('button', { type: 'button', disabled: !state.roster.length, onClick: () => downloadCanvas(s, message) },
            icon('download'), 'Download for Canvas'))),
      message));
  }

  async function downloadCanvas(s, message) {
    const header = headerOf(s);
    const graded = closedIn(s);
    // Keep the name it went to Canvas under, so renaming the day later
    // doesn't lose the link.
    if (!s.canvas_column && !(await saveHeader(s, header, message))) return;
    const rows = [
      ['Student', 'ID', 'SIS User ID', 'SIS Login ID', 'Section', header],
      ['Points Possible', '', '', '', '', formatPoints(sum(graded, null).max)],
      ...state.roster.map((r) => [...idCells(r), formatPoints(sum(graded, r.id).got)]),
    ];
    downloadCsvFile(rows, `${course.name} ${course.term} ${columnName(header)} for Canvas.csv`);
    drawExport();
  }

  load();
  return { stop() { stopped = true; } };
}
