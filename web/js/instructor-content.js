// Instructor Content tab, modeled on Top Hat's Content page:
//   left   class days (folders, newest first) with their questions; search
//   right  the selected class day (its questions, add a question) or the
//          selected question (present, results, points, every student's
//          answer and score)
// Questions and answers update live through Realtime.
import { supabase, el, setChildren, showMessage, illustration } from './common.js';
import { present } from './presenter.js';
import { takeAttendance } from './attendance-screen.js';
import { openPopOut, onPopOutChange } from './pop-out.js';
import { formatDistance, IMPRECISE_M } from './location.js';
import {
  LETTERS, TYPES, icon, wordCounts, parseClicks, signedUrl, fetchAll,
  hasCorrectAnswer, isCorrect, maxPoints, scoreFor, formatPoints,
} from './questions.js';

const MAX_OPTIONS = 10;
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function dayLabel(iso, { long = false } = {}) {
  const d = new Date(`${iso}T12:00:00`);
  const opts = long ? { weekday: 'long', month: 'long', day: 'numeric' } : { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
export const sessionName = (s) => `${dayLabel(s.session_date)}${s.title ? `: ${s.title}` : ''}`;
const timeLabel = (ts) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function iconButton(name, label, onClick, extra = '') {
  return el('button', { type: 'button', class: `icon-button ${extra}`, title: label, 'aria-label': label, onClick }, icon(name));
}

// Opens a submitted file in a new tab through a short-lived signed link.
async function openFile(path) {
  const w = window.open('', '_blank');
  try {
    const url = await signedUrl('submissions', path);
    if (w) { w.opener = null; w.location.href = url; } else location.href = url;
  } catch {
    w?.close();
    alert('That file is missing.');
  }
}

// Removes a question's stored files (its image and students' uploads).
async function removeFiles(questions, responses) {
  const images = questions.map((q) => q.image_path).filter(Boolean);
  if (images.length) await supabase.storage.from('question-images').remove(images);
  const fileQuestions = new Set(questions.filter((q) => q.type === 'file_upload').map((q) => q.id));
  const files = responses.filter((r) => fileQuestions.has(r.question_id)).map((r) => r.answer);
  for (let i = 0; i < files.length; i += 100) {
    await supabase.storage.from('submissions').remove(files.slice(i, i + 100));
  }
}

export const attendanceOpen = (s) => !!s?.attendance_opens_at && !s.attendance_closes_at;
export const isFlagged = (row) => row?.location_status === 'unverified' || row?.location_status === 'failed';

const ERROR_TEXT = { 1: 'location blocked on the phone', 2: 'location turned off', 3: 'phone took too long' };

function statusBadge(row) {
  if (!row) return el('span', { class: 'badge absent' }, 'Absent');
  if (row.location_status === 'manual') return el('span', { class: 'badge correct' }, 'Present (marked by you)');
  if (row.location_status === 'verified') return el('span', { class: 'badge correct' }, 'Present');
  return el('span', { class: 'badge flagged', title: 'Counts as present; location not confirmed' }, '⚑ Present, flagged');
}

function locationText(row, radius) {
  if (row.location_status === 'manual') return '';
  if (row.location_status === 'failed') return `No location: ${ERROR_TEXT[row.error_code] ?? 'none sent'}`;
  if (row.accuracy_m > IMPRECISE_M) return `Approximate only (±${formatDistance(row.accuracy_m)}): Precise Location off`;
  if (row.distance_m === null || row.distance_m === undefined) return 'No class location to compare with';
  const text = `${formatDistance(row.distance_m)} from you, ±${formatDistance(row.accuracy_m)}`;
  return row.location_status === 'unverified' && radius ? `${text} (area: ${formatDistance(radius)})` : text;
}

export function contentView({ course, container }) {
  let stopped = false;
  const state = {
    sessions: [],
    questions: [],
    roster: [],
    loaded: false,
    expanded: new Set(),
    search: '',
    selection: null, // { kind: 'session' | 'question' | 'new-day' | 'none', id }
  };
  let detail = null; // { update(), reload(), stop() }
  let treeTimer = null;
  let detailTimer = null;

  const sById = (id) => state.sessions.find((s) => s.id === id);
  const qById = (id) => state.questions.find((q) => q.id === id);
  const questionsOf = (sessionId) => state.questions.filter((q) => q.session_id === sessionId);
  const signedIn = () => state.roster.filter((r) => r.auth_user_id).length;

  const treeList = el('div', { class: 'tree' });
  const search = el('input', {
    type: 'search', class: 'search', placeholder: 'Search content', 'aria-label': 'Search content',
    onInput: (e) => { state.search = e.target.value.trim().toLowerCase(); drawTree(); },
  });
  const detailPane = el('section', { class: 'detail-pane' }, el('p', { class: 'muted' }, 'Loading…'));
  setChildren(container, el('div', { class: 'content-layout' },
    el('aside', { class: 'tree-pane' },
      el('div', { class: 'tree-head' },
        el('div', {}, el('div', { class: 'eyebrow' }, course.name), el('strong', {}, 'All content')),
        el('button', { type: 'button', class: 'pill-button', onClick: () => select({ kind: 'new-day' }) },
          icon('plus'), 'Class day')),
      el('div', { class: 'search-wrap' }, icon('search'), search),
      treeList),
    detailPane));

  // ---------------------------------------------------------------- loading
  async function loadTree() {
    let sessions;
    let questions;
    try {
      const s = await supabase.from('class_sessions').select('id, session_date, title, created_at, attendance_opens_at, attendance_closes_at')
        .eq('course_id', course.id)
        .order('session_date', { ascending: false }).order('created_at', { ascending: false });
      if (s.error) throw s.error;
      sessions = s.data;
      questions = await fetchAll(() => supabase.from('questions')
        .select('id, session_id, position, prompt, type, options, image_path, max_clicks, is_open, opened_at, closed_at, participation_points, correctness_points, created_at, class_sessions!inner(course_id)')
        .eq('class_sessions.course_id', course.id)
        .order('position').order('created_at'));
    } catch (error) {
      if (!stopped) showMessage(detailPane, error.message, 'error');
      return;
    }
    if (stopped) return;
    state.sessions = sessions;
    state.questions = questions.map(({ class_sessions: _, ...q }) => q);

    let reselect = false;
    if (!state.loaded) {
      state.loaded = true;
      const first = sessions.find((s) => s.session_date === today()) ?? sessions[0];
      if (first) state.expanded.add(first.id);
      state.selection = first ? { kind: 'session', id: first.id } : { kind: 'none' };
      reselect = true;
    }
    const sel = state.selection;
    if ((sel.kind === 'question' && !qById(sel.id)) || (sel.kind === 'session' && !sById(sel.id))) {
      state.selection = sessions[0] ? { kind: 'session', id: sessions[0].id } : { kind: 'none' };
      reselect = true;
    }
    drawTree();
    if (reselect || !detail) renderDetail(); else detail.update();
  }

  async function loadRoster() {
    const { data } = await supabase.from('roster').select('id, name, auth_user_id').eq('course_id', course.id).order('name');
    state.roster = data ?? [];
  }

  function schedule(kind) {
    if (kind === 'tree') {
      clearTimeout(treeTimer);
      treeTimer = setTimeout(loadTree, 400);
    } else {
      clearTimeout(detailTimer);
      detailTimer = setTimeout(() => detail?.reload(), 500);
    }
  }

  const channel = supabase.channel(`instructor-content-${course.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'questions' }, () => schedule('tree'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'responses' }, () => schedule('detail'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'class_sessions', filter: `course_id=eq.${course.id}` }, () => schedule('tree'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => schedule('detail'))
    .subscribe();

  const stopListening = onPopOutChange(() => { schedule('tree'); schedule('detail'); });

  // ------------------------------------------------------------------- tree
  function select(selection) {
    state.selection = selection;
    drawTree();
    renderDetail();
  }

  function drawTree() {
    const term = state.search;
    const sel = state.selection ?? {};
    const nodes = [];
    for (const s of state.sessions) {
      const qs = questionsOf(s.id);
      const dayMatches = !term || sessionName(s).toLowerCase().includes(term);
      const shown = dayMatches ? qs : qs.filter((q) => q.prompt.toLowerCase().includes(term));
      if (term && !dayMatches && !shown.length) continue;
      const open = term ? shown.length > 0 : state.expanded.has(s.id);
      nodes.push(el('div', { class: 'tree-folder' },
        el('div', { class: `tree-row folder${sel.kind === 'session' && sel.id === s.id ? ' selected' : ''}` },
          el('button', {
            type: 'button', class: `twisty${open ? ' open' : ''}`, 'aria-expanded': String(open),
            'aria-label': open ? 'Collapse' : 'Expand',
            onClick() { if (state.expanded.has(s.id)) state.expanded.delete(s.id); else state.expanded.add(s.id); drawTree(); },
          }, icon('chevron')),
          el('button', {
            type: 'button', class: 'tree-label',
            onClick() { state.expanded.add(s.id); select({ kind: 'session', id: s.id }); },
          },
          el('span', { class: 'tree-icon folder-icon' }, icon('folder')),
          el('span', { class: 'tree-text' },
            el('span', { class: 'tree-title' }, sessionName(s)),
            el('span', { class: 'tree-sub' }, s.session_date === today() ? 'Today · ' : '', plural(qs.length, 'question'))),
          qs.some((q) => q.is_open) || attendanceOpen(s)
            ? el('span', { class: 'live-dot', title: attendanceOpen(s) ? 'Attendance is open' : 'A question is open' }) : null)),
        open ? el('div', { class: 'tree-children' }, shown.map((q) => el('button', {
          type: 'button',
          class: `tree-row question${sel.kind === 'question' && sel.id === q.id ? ' selected' : ''}${q.opened_at ? '' : ' draft'}`,
          onClick: () => select({ kind: 'question', id: q.id }),
        },
        el('span', { class: 'tree-icon' }, icon(TYPES[q.type]?.icon ?? 'list')),
        el('span', { class: 'tree-title' }, q.prompt),
        q.is_open ? el('span', { class: 'live-dot', title: 'Open now' }) : null))) : null));
    }
    setChildren(treeList, nodes.length ? nodes
      : el('p', { class: 'muted pad' }, term ? 'Nothing matches your search.' : 'No class days yet.'));
  }

  // ----------------------------------------------------------------- detail
  function renderDetail() {
    detail?.stop?.();
    detail = null;
    const sel = state.selection ?? { kind: 'none' };
    if (sel.kind === 'question' && qById(sel.id)) detail = questionDetail(sel.id);
    else if (sel.kind === 'session' && sById(sel.id)) detail = sessionDetail(sel.id);
    else if (sel.kind === 'new-day') detail = newDayDetail();
    else {
      setChildren(detailPane, el('div', { class: 'empty' },
        illustration('classroom-waiting'),
        el('h2', {}, state.sessions.length ? 'Choose a class day or a question' : 'No class days yet'),
        el('p', {}, 'Each class day holds the questions you ask that day.'),
        state.sessions.some((s) => s.session_date === today()) ? null
          : el('button', { type: 'button', onClick: () => createDay(today(), '') }, 'Start today\'s class')));
    }
    detailPane.scrollTop = 0;
  }

  async function createDay(date, title, message = null) {
    if (state.sessions.some((s) => s.session_date === date)) {
      const existing = state.sessions.find((s) => s.session_date === date);
      if (message) showMessage(message, `There's already a class day on ${dayLabel(date)}. Opening it.`, 'info');
      state.expanded.add(existing.id);
      select({ kind: 'session', id: existing.id });
      return;
    }
    const { data, error } = await supabase.from('class_sessions')
      .insert({ course_id: course.id, session_date: date, title: title || null })
      .select('id').single();
    if (error) { if (message) showMessage(message, error.message, 'error'); else alert(error.message); return; }
    state.expanded.add(data.id);
    state.selection = { kind: 'session', id: data.id };
    await loadTree();
    renderDetail();
  }

  function newDayDetail() {
    const message = el('div');
    const date = el('input', { type: 'date', id: 'day-date', required: true, value: today() });
    const title = el('input', { type: 'text', id: 'day-title', maxlength: '120', placeholder: 'e.g. Repairing (part 2)' });
    setChildren(detailPane, el('form', {
      class: 'card narrow-card',
      onSubmit(e) { e.preventDefault(); createDay(date.value, title.value.trim(), message); },
    },
    el('h2', {}, 'New class day'),
    el('p', { class: 'muted' }, 'A class day is a folder for the questions you ask that day. You can set one up ahead of time; students see a question only once you start it.'),
    el('div', { class: 'grid' },
      el('div', {}, el('label', { for: 'day-date' }, 'Date'), date),
      el('div', {}, el('label', { for: 'day-title' }, 'Topic (optional)'), title)),
    el('button', { type: 'submit' }, 'Create class day'),
    message));
    title.focus();
    return { update() {}, reload() {} };
  }

  // ---------------------------------------------------------- class day view
  function sessionDetail(sessionId) {
    let counts = new Map();
    let keys = new Map();
    let editing = false;
    const head = el('div');
    const list = el('div', { class: 'card flush' });
    const form = addQuestionForm(sessionId);
    const attendance = attendanceCard(sessionId);
    setChildren(detailPane, head, attendance.node, list, form);

    async function reload() {
      const ids = questionsOf(sessionId).map((q) => q.id);
      if (ids.length) {
        try {
          const [rows, k] = await Promise.all([
            fetchAll(() => supabase.from('responses').select('question_id').in('question_id', ids)),
            supabase.from('answer_keys').select('question_id, correct_answer').in('question_id', ids),
          ]);
          counts = new Map();
          for (const r of rows) counts.set(r.question_id, (counts.get(r.question_id) ?? 0) + 1);
          keys = new Map((k.data ?? []).map((x) => [x.question_id, x.correct_answer]));
        } catch { /* counts stay as they were */ }
      }
      await attendance.reload();
      if (!stopped) update();
    }

    function update() {
      const s = sById(sessionId);
      if (!s) return;
      if (!editing) drawHead(s);
      drawList(s);
      attendance.update();
    }

    function drawHead(s) {
      const qs = questionsOf(sessionId);
      const next = qs.find((q) => !q.opened_at) ?? qs[0];
      setChildren(head, el('div', { class: 'detail-head' },
        el('div', { class: 'eyebrow' }, icon('folder'), 'Class day', s.session_date === today() ? ' · Today' : ''),
        el('div', { class: 'title-row' },
          el('h1', {}, s.title || dayLabel(s.session_date, { long: true })),
          el('div', { class: 'actions' },
            iconButton('pencil', 'Edit class day', () => { editing = true; drawEdit(s); }),
            iconButton('trash', 'Delete class day', () => removeDay(s)))),
        s.title ? el('p', { class: 'muted' }, dayLabel(s.session_date, { long: true })) : null,
        el('div', { class: 'toolbar' },
          next ? el('button', { type: 'button', onClick: () => presentFrom(s, next.id) },
            icon('present'), next.opened_at ? 'Present' : `Present question ${qs.indexOf(next) + 1}`) : null,
          el('button', { type: 'button', class: 'secondary', onClick: () => form.scrollIntoView({ behavior: 'smooth' }) },
            icon('plus'), 'Add a question'))));
    }

    function drawEdit(s) {
      const message = el('div');
      const date = el('input', { type: 'date', id: 'edit-day-date', required: true, value: s.session_date });
      const title = el('input', { type: 'text', id: 'edit-day-title', maxlength: '120', value: s.title ?? '', placeholder: 'e.g. Repairing (part 2)' });
      setChildren(head, el('form', {
        class: 'card',
        async onSubmit(e) {
          e.preventDefault();
          if (state.sessions.some((x) => x.id !== s.id && x.session_date === date.value)) {
            showMessage(message, `There's already a class day on ${dayLabel(date.value)}.`, 'error');
            return;
          }
          const { error } = await supabase.from('class_sessions')
            .update({ session_date: date.value, title: title.value.trim() || null }).eq('id', s.id);
          if (error) { showMessage(message, error.message, 'error'); return; }
          editing = false;
          await loadTree();
        },
      },
      el('h3', { style: 'margin-top:0' }, 'Edit class day'),
      el('div', { class: 'grid' },
        el('div', {}, el('label', { for: 'edit-day-date' }, 'Date'), date),
        el('div', {}, el('label', { for: 'edit-day-title' }, 'Topic (optional)'), title)),
      el('div', { class: 'toolbar' },
        el('button', { type: 'submit' }, 'Save'),
        el('button', { type: 'button', class: 'quiet', onClick: () => { editing = false; update(); } }, 'Cancel')),
      message));
      title.focus();
    }

    function drawList(s) {
      const qs = questionsOf(s.id);
      if (!qs.length) {
        setChildren(list, el('p', { class: 'muted pad' }, 'No questions yet. Add one below.'));
        return;
      }
      setChildren(list, el('ol', { class: 'q-list' }, qs.map((q, i) => {
        const status = q.is_open ? ['Open', 'open'] : q.opened_at ? ['Closed', 'closed'] : ['Not started', 'draft'];
        const n = counts.get(q.id) ?? 0;
        return el('li', { class: `q-item ${status[1]}` },
          el('button', { type: 'button', class: 'q-item-main', onClick: () => select({ kind: 'question', id: q.id }) },
            el('span', { class: 'q-num' }, String(i + 1)),
            el('span', { class: 'tree-icon' }, icon(TYPES[q.type]?.icon ?? 'list')),
            el('span', { class: 'q-item-text' },
              el('span', { class: 'q-item-prompt' }, q.prompt),
              el('span', { class: 'q-item-sub' },
                `${TYPES[q.type]?.label} · worth ${formatPoints(maxPoints(q, keys.get(q.id) ?? null))}`,
                q.opened_at ? ` · ${n} answered` : '')),
            el('span', { class: `badge ${status[1]}` }, status[0])),
          el('button', { type: 'button', class: 'secondary small-button', onClick: () => presentFrom(s, q.id) }, 'Present'));
      })));
    }

    async function removeDay(s) {
      const qs = questionsOf(s.id);
      const warning = qs.length
        ? `Delete ${sessionName(s)} and its ${plural(qs.length, 'question')}? Every answer to them will be deleted too. This can't be undone.`
        : `Delete ${sessionName(s)}?`;
      if (!confirm(warning)) return;
      let responses = [];
      const fileIds = qs.filter((q) => q.type === 'file_upload').map((q) => q.id);
      if (fileIds.length) {
        try { responses = await fetchAll(() => supabase.from('responses').select('question_id, answer').in('question_id', fileIds)); } catch { /* files stay */ }
      }
      const { error } = await supabase.from('class_sessions').delete().eq('id', s.id);
      if (error) { alert(error.message); return; }
      await removeFiles(qs, responses);
      state.selection = { kind: 'none' };
      await loadTree();
      renderDetail();
    }

    update();
    reload();
    return { update, reload, stop() {} };
  }

  // ------------------------------------------------------------- attendance
  function attendanceCard(sessionId) {
    let rows = new Map(); // student_id -> attendance row
    let radius = null;
    let filter = 'all';
    let showList = false;
    const node = el('div', { class: 'card attendance-card' });

    async function reload() {
      const [a, sec] = await Promise.all([
        supabase.from('attendance')
          .select('student_id, checked_in_at, location_status, accuracy_m, distance_m, error_code, device, browser')
          .eq('session_id', sessionId),
        supabase.from('session_secrets').select('radius_m').eq('session_id', sessionId).maybeSingle(),
      ]);
      if (a.error) return;
      rows = new Map(a.data.map((r) => [r.student_id, r]));
      radius = sec.data?.radius_m ?? null;
    }

    function open() {
      const s = sById(sessionId);
      if (openPopOut({ view: 'attendance', session: sessionId })) return;
      popOutBlocked();
      takeAttendance({
        course, classSession: s, alreadyOpen: attendanceOpen(s),
        onExit: async () => { await loadTree(); detail?.reload(); },
      });
    }

    async function close() {
      const { error } = await supabase.rpc('stop_attendance', { p_session_id: sessionId });
      if (error) alert(error.message);
      await loadTree();
    }

    async function mark(student, present) {
      const { error } = present
        ? await supabase.from('attendance').insert({ session_id: sessionId, student_id: student.id, location_status: 'manual' })
        : await supabase.from('attendance').delete().eq('session_id', sessionId).eq('student_id', student.id);
      if (error && error.code !== '23505') { alert(error.message); return; }
      await reload();
      update();
    }

    function update() {
      const s = sById(sessionId);
      if (!s) return;
      const taken = !!s.attendance_opens_at;
      const isOpen = attendanceOpen(s);
      const present = state.roster.filter((r) => rows.has(r.id));
      const flagged = present.filter((r) => isFlagged(rows.get(r.id)));
      const absent = state.roster.length - present.length;

      let summary;
      let actions;
      if (!taken) {
        summary = el('p', { class: 'muted' }, 'Not taken yet. Students type a code from the screen, and their phones check that they\'re near you.');
        actions = [el('button', { type: 'button', onClick: open }, icon('present'), 'Take attendance')];
      } else {
        summary = el('p', { class: 'att-summary' },
          isOpen ? el('span', { class: 'badge open' }, 'Open') : null,
          el('strong', {}, `${present.length} present`),
          flagged.length ? el('span', { class: 'flag-text' }, ` (${flagged.length} flagged)`) : null,
          ` · ${absent} absent`);
        actions = isOpen
          ? [el('button', { type: 'button', onClick: open }, icon('present'), 'Show code'),
             el('button', { type: 'button', class: 'secondary', onClick: close }, 'Close attendance')]
          : [el('button', { type: 'button', class: 'secondary', onClick: open }, 'Take attendance again')];
      }

      const filterSelect = el('select', {
        class: 'compact', 'aria-label': 'Show',
        onChange: (e) => { filter = e.target.value; update(); },
      }, [['all', 'All students'], ['present', 'Present'], ['flagged', 'Flagged'], ['absent', 'Absent']]
        .map(([v, label]) => el('option', { value: v, selected: filter === v }, label)));

      const shown = state.roster.filter((r) => {
        const row = rows.get(r.id);
        if (filter === 'present') return !!row;
        if (filter === 'flagged') return row && isFlagged(row);
        if (filter === 'absent') return !row;
        return true;
      });

      setChildren(node,
        el('div', { class: 'card-head' },
          el('h3', {}, 'Attendance'),
          el('div', { class: 'toolbar' }, actions)),
        el('div', { class: 'pad-x' }, summary,
          taken && state.roster.length
            ? el('button', { type: 'button', class: 'link', 'aria-expanded': String(showList), onClick: () => { showList = !showList; update(); } },
                showList ? 'Hide students ▴' : 'See who checked in ▾')
            : null),
        taken && showList ? el('div', {},
          el('div', { class: 'toolbar pad-x' }, filterSelect,
            el('span', { class: 'small' }, 'Flagged students count as present. Their location couldn\'t be confirmed, so check whether the same names come up every week.')),
          el('table', { class: 'grade-table att-table' },
            el('thead', {}, el('tr', {},
              el('th', {}, 'Student'), el('th', {}, 'Status'), el('th', {}, 'Checked in'),
              el('th', {}, 'Location'), el('th', {}, 'Phone'), el('th', {}, ''))),
            el('tbody', {}, shown.map((r) => {
              const row = rows.get(r.id);
              return el('tr', {},
                el('td', {}, r.name),
                el('td', {}, statusBadge(row)),
                el('td', {}, row ? new Date(row.checked_in_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '—'),
                el('td', { class: 'small' }, row ? locationText(row, radius) : ''),
                el('td', { class: 'small' }, row ? [row.device, row.browser].filter(Boolean).join(' · ') : ''),
                el('td', {}, row
                  ? el('button', { type: 'button', class: 'quiet small-button', onClick: () => mark(r, false) }, 'Mark absent')
                  : el('button', { type: 'button', class: 'secondary small-button', onClick: () => mark(r, true) }, 'Mark present')));
            })))) : null);
    }

    return { node, reload, update };
  }

  // Presenting opens in a pop-out window for the projector. If the browser
  // blocks it, it opens over the dashboard instead.
  function popOutBlocked() {
    alert('Your browser blocked the projector window, so this opens here instead. To get the separate window, allow pop-ups for this site in your browser\'s address bar.');
  }

  function presentFrom(classSession, questionId) {
    if (openPopOut({ view: 'question', session: classSession.id, question: questionId })) return;
    popOutBlocked();
    const qs = questionsOf(classSession.id);
    present({
      course, classSession, questions: qs,
      startIndex: Math.max(0, qs.findIndex((q) => q.id === questionId)),
      onExit: () => { loadTree(); detail?.reload(); },
    });
  }

  // ----------------------------------------------------------- question view
  function questionDetail(qid) {
    let data = { responses: [], key: null, overrides: new Map(), loaded: false };
    let editing = false;
    let gradingDirty = false;
    let gradingFilter = 'all';
    let gradingSearch = '';
    const q = () => qById(qid);

    const head = el('div');
    const tiles = el('div', { class: 'stat-tiles' });
    const settings = el('div');
    const results = el('div');
    const gradingTable = el('div');
    const gradingSearchInput = el('input', {
      type: 'search', class: 'search compact', placeholder: 'Search students', 'aria-label': 'Search students',
      onInput: (e) => { gradingSearch = e.target.value.trim().toLowerCase(); drawGrading(true); },
    });
    const gradingFilterSelect = el('select', {
      class: 'compact', 'aria-label': 'Show',
      onChange: (e) => { gradingFilter = e.target.value; drawGrading(true); },
    },
    el('option', { value: 'all' }, 'All students'),
    el('option', { value: 'answered' }, 'Answered'),
    el('option', { value: 'missing' }, 'Not answered'));
    const gradingTitle = el('h3', {});
    const grading = el('div', { class: 'card flush' },
      el('div', { class: 'card-head' }, gradingTitle,
        el('div', { class: 'toolbar' }, gradingFilterSelect, gradingSearchInput)),
      gradingTable);
    gradingTable.addEventListener('focusout', () => setTimeout(() => {
      if (gradingDirty && !gradingTable.contains(document.activeElement)) drawGrading(true);
    }, 0));

    setChildren(detailPane, head, tiles, settings, results, grading);

    async function reload() {
      try {
        const [responses, k, o] = await Promise.all([
          fetchAll(() => supabase.from('responses').select('question_id, student_id, answer, submitted_at').eq('question_id', qid).order('submitted_at')),
          supabase.from('answer_keys').select('correct_answer').eq('question_id', qid).maybeSingle(),
          supabase.from('score_overrides').select('student_id, points').eq('question_id', qid),
        ]);
        if (k.error) throw k.error;
        if (o.error) throw o.error;
        const firstLoad = !data.loaded;
        data = {
          responses,
          key: k.data?.correct_answer ?? null,
          overrides: new Map(o.data.map((x) => [x.student_id, Number(x.points)])),
          loaded: true,
        };
        if (stopped || !q()) return;
        if (firstLoad) drawSettings();
        update();
      } catch (error) {
        if (!stopped) showMessage(results, error.message, 'error');
      }
    }

    function update() {
      if (!q()) return;
      if (!editing) drawHead();
      if (!data.loaded) return;
      drawTiles();
      drawResults();
      drawGrading(false);
    }

    function drawHead() {
      const Q = q();
      const s = sById(Q.session_id);
      const qs = questionsOf(Q.session_id);
      const [label, cls, note] = Q.is_open ? ['Open now', 'open', 'Students can answer now.']
        : Q.opened_at ? [`Closed ${timeLabel(Q.closed_at ?? Q.opened_at)}`, 'closed', 'Presenting it again reopens it.']
          : ['Not started', 'draft', 'Students can\'t see it until you start it.'];
      setChildren(head,
        el('div', { class: `status-strip ${cls}` },
          el('span', { class: `badge ${cls}` }, label),
          el('span', { class: 'muted note' }, note),
          el('span', { class: 'spacer' }),
          Q.is_open ? el('button', { type: 'button', class: 'secondary', onClick: closeIt }, 'Close') : null,
          el('button', { type: 'button', onClick: () => presentFrom(s, Q.id) }, icon('present'), 'Present')),
        el('div', { class: 'detail-head' },
          el('div', { class: 'eyebrow' },
            icon(TYPES[Q.type]?.icon ?? 'list'),
            `Question ${qs.indexOf(Q) + 1} · ${TYPES[Q.type]?.label} · `,
            el('button', { type: 'button', class: 'link', onClick: () => select({ kind: 'session', id: s.id }) }, sessionName(s))),
          el('div', { class: 'title-row' },
            el('h1', { class: 'q-prompt' }, Q.prompt),
            el('div', { class: 'actions' },
              iconButton('pencil', 'Edit question', () => { editing = true; drawEdit(); }),
              iconButton('trash', 'Delete question', removeIt))),
          Q.type === 'multiple_choice'
            ? el('ol', { class: 'choice-list' }, Q.options.map((text, i) => el('li', { class: data.key === LETTERS[i] ? 'correct' : '' },
                el('span', { class: 'letter' }, LETTERS[i]), text, data.key === LETTERS[i] ? el('span', { class: 'p-check' }, ' ✓') : null)))
            : null,
          Q.type === 'click_target' ? targetThumb(Q) : null));
    }

    function targetThumb(Q) {
      const img = el('img', { class: 'q-thumb', alt: 'Image students tap on' });
      signedUrl('question-images', Q.image_path).then((url) => { img.src = url; }).catch(() => {});
      return el('div', {}, img, el('p', { class: 'small', style: 'margin-top:6px' }, `${plural(Q.max_clicks, 'tap')} per student`));
    }

    function drawEdit() {
      const Q = q();
      const message = el('div');
      const prompt = el('textarea', { id: 'edit-prompt', rows: '3', required: true }, Q.prompt);
      const options = el('textarea', { id: 'edit-options', rows: String(Math.max(3, Q.options.length)) }, Q.options.join('\n'));
      const clicks = el('select', { id: 'edit-clicks', class: 'compact' }, [1, 2, 3, 4, 5].map((n) =>
        el('option', { value: String(n), selected: n === Q.max_clicks }, plural(n, 'tap'))));
      setChildren(head, el('form', {
        class: 'card',
        async onSubmit(e) {
          e.preventDefault();
          const patch = { prompt: prompt.value.trim() };
          if (!patch.prompt) { prompt.focus(); return; }
          if (Q.type === 'multiple_choice') {
            const choices = options.value.split('\n').map((x) => x.trim()).filter(Boolean);
            if (choices.length < 2 || choices.length > MAX_OPTIONS) {
              showMessage(message, `Give 2 to ${MAX_OPTIONS} answer choices, one per line.`, 'error');
              return;
            }
            const usedLetters = data.responses.map((r) => LETTERS.indexOf(r.answer));
            if (choices.length < Q.options.length && usedLetters.some((i) => i >= choices.length)) {
              showMessage(message, 'Students already chose an answer you removed. Keep at least as many choices, or delete the question and make a new one.', 'error');
              return;
            }
            patch.options = choices;
            if (data.key && LETTERS.indexOf(data.key) >= choices.length) {
              await supabase.from('answer_keys').delete().eq('question_id', Q.id);
            }
          }
          if (Q.type === 'click_target') patch.max_clicks = Number(clicks.value);
          const { error } = await supabase.from('questions').update(patch).eq('id', Q.id);
          if (error) { showMessage(message, error.message, 'error'); return; }
          editing = false;
          await loadTree();
          await reload();
          drawSettings();
        },
      },
      el('h3', { style: 'margin-top:0' }, 'Edit question'),
      el('label', { for: 'edit-prompt' }, 'Question'), prompt,
      Q.type === 'multiple_choice' ? [el('label', { for: 'edit-options' }, 'Answer choices (one per line)'), options] : null,
      Q.type === 'click_target' ? [el('label', { for: 'edit-clicks' }, 'Taps per student'), clicks] : null,
      el('div', { class: 'toolbar' },
        el('button', { type: 'submit' }, 'Save'),
        el('button', { type: 'button', class: 'quiet', onClick: () => { editing = false; drawHead(); } }, 'Cancel')),
      message));
      prompt.focus();
    }

    function scoreOf(studentId, answerOf) {
      return scoreFor(q(), answerOf.get(studentId) ?? null, data.key, data.overrides.get(studentId));
    }

    function drawTiles() {
      const Q = q();
      const n = data.responses.length;
      const keyed = hasCorrectAnswer(Q, data.key);
      const max = maxPoints(Q, data.key);
      const answerOf = new Map(data.responses.map((r) => [r.student_id, r.answer]));
      const avg = state.roster.length
        ? state.roster.reduce((sum, r) => sum + scoreOf(r.id, answerOf), 0) / state.roster.length : 0;
      const right = keyed ? data.responses.filter((r) => isCorrect(Q, r.answer, data.key)).length : 0;
      setChildren(tiles,
        el('div', { class: 'tile' },
          el('div', { class: 'tile-label' }, 'Answered'),
          el('div', { class: 'tile-value' }, String(n), el('span', {}, ` / ${signedIn()}`)),
          el('div', { class: 'tile-sub' }, `signed in · ${state.roster.length} on the roster`)),
        el('div', { class: 'tile' },
          el('div', { class: 'tile-label' }, 'Worth'),
          el('div', { class: 'tile-value' }, formatPoints(max), el('span', {}, max === 1 ? ' point' : ' points')),
          el('div', { class: 'tile-sub' }, `${formatPoints(Q.participation_points)} for answering`,
            keyed ? ` + ${formatPoints(Q.correctness_points)} if correct` : '')),
        keyed ? el('div', { class: 'tile' },
          el('div', { class: 'tile-label' }, 'Correct'),
          el('div', { class: 'tile-value' }, String(right), el('span', {}, ` / ${n}`)),
          el('div', { class: 'tile-sub' }, n ? `${Math.round((right / n) * 100)}% of answers` : 'no answers yet')) : null,
        el('div', { class: 'tile' },
          el('div', { class: 'tile-label' }, 'Class average'),
          el('div', { class: 'tile-value' }, formatPoints(avg), el('span', {}, ` / ${formatPoints(max)}`)),
          el('div', { class: 'tile-sub' }, 'across the whole roster')));
    }

    function drawSettings() {
      const Q = q();
      const canKey = Q.type === 'multiple_choice' || Q.type === 'word_answer';
      const message = el('div');
      const part = el('input', { type: 'number', id: 'pts-part', min: '0', step: '0.5', value: formatPoints(Q.participation_points), class: 'num' });
      const corr = el('input', { type: 'number', id: 'pts-corr', min: '0', step: '0.5', value: formatPoints(Q.correctness_points), class: 'num' });
      const keySelect = el('select', { id: 'pts-key' },
        el('option', { value: '' }, 'No correct answer (opinion question)'),
        Q.options.map((text, i) => el('option', { value: LETTERS[i], selected: data.key === LETTERS[i] }, `${LETTERS[i]}. ${text}`)));
      const accepted = el('textarea', { id: 'pts-accepted', rows: '3', placeholder: 'One accepted answer per line (optional)' },
        Q.type === 'word_answer' ? (data.key ?? '') : '');

      setChildren(settings, el('form', {
        class: 'card',
        async onSubmit(e) {
          e.preventDefault();
          const p = Number(part.value);
          const c = Number(corr.value);
          if (!(p >= 0) || (canKey && !(c >= 0))) { showMessage(message, 'Points must be 0 or more.', 'error'); return; }
          const { error } = await supabase.from('questions')
            .update({ participation_points: p, correctness_points: canKey ? c : Q.correctness_points }).eq('id', Q.id);
          if (error) { showMessage(message, error.message, 'error'); return; }
          if (canKey) {
            const key = Q.type === 'multiple_choice' ? keySelect.value
              : [...new Set(accepted.value.split('\n').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean))].join('\n');
            const del = await supabase.from('answer_keys').delete().eq('question_id', Q.id);
            const ins = key ? await supabase.from('answer_keys').insert({ question_id: Q.id, correct_answer: key }) : { error: null };
            if (del.error || ins.error) { showMessage(message, (del.error || ins.error).message, 'error'); return; }
          }
          await loadTree();
          await reload();
          drawSettings();
          showMessage(settings.querySelector('.message-slot'), 'Saved. Every student\'s score is updated.', 'ok');
        },
      },
      el('h3', { style: 'margin-top:0' }, 'Points'),
      el('div', { class: 'points-grid' },
        el('div', {}, el('label', { for: 'pts-part' }, 'For answering'), part,
          el('p', { class: 'hint' }, 'Participation: every student who answers gets these.')),
        canKey ? el('div', {}, el('label', { for: 'pts-corr' }, 'For a correct answer'), corr,
          el('p', { class: 'hint' }, 'Added on top when the answer is right.')) : null),
      Q.type === 'multiple_choice' ? [el('label', { for: 'pts-key' }, 'Correct answer'), keySelect] : null,
      Q.type === 'word_answer' ? [el('label', { for: 'pts-accepted' }, 'Accepted answers'), accepted,
        el('p', { class: 'hint' }, 'Capital letters and extra spaces don\'t matter. Leave empty if any answer is fine.')] : null,
      canKey ? null : el('p', { class: 'hint' }, `${TYPES[Q.type]?.label} questions have no correct answer, so students earn the points for answering. You can change any student's score below.`),
      el('div', { class: 'toolbar' }, el('button', { type: 'submit' }, 'Save points')),
      el('div', { class: 'message-slot' }, message)));
    }

    function drawResults() {
      const Q = q();
      const n = data.responses.length;
      let body;
      if (!n) {
        body = el('p', { class: 'muted' }, Q.opened_at ? 'No responses yet.' : 'Results show here once you start the question.');
      } else if (Q.type === 'multiple_choice') {
        const counts = {};
        for (const r of data.responses) counts[r.answer] = (counts[r.answer] ?? 0) + 1;
        body = bars(Q.options.map((text, i) => ({ label: `${LETTERS[i]}. ${text}`, n: counts[LETTERS[i]] ?? 0, correct: data.key === LETTERS[i] })), n);
      } else if (Q.type === 'word_answer') {
        const words = wordCounts(data.responses.map((r) => r.answer)).slice(0, 10);
        body = bars(words.map((w) => ({ label: w.word, n: w.count, correct: data.key && isCorrect(Q, w.word, data.key) })), n);
      } else if (Q.type === 'click_target') {
        const taps = data.responses.reduce((sum, r) => sum + parseClicks(r.answer).length, 0);
        body = el('p', {}, `${plural(taps, 'tap')} so far. Present the question and choose Responses to see the heat map.`);
      } else if (Q.type === 'discussion') {
        body = el('p', {}, `${plural(n, 'reply', 'replies')}. Read them below with names, or present them to the class without names.`);
      } else {
        body = el('p', {}, `${plural(n, 'file')} turned in. Open them below. Files are never shown when presenting.`);
      }
      setChildren(results, el('div', { class: 'card' },
        el('h3', { style: 'margin-top:0' }, 'Results'),
        body));
    }

    function answerCell(Q, answer) {
      if (answer === null || answer === undefined) return el('span', { class: 'muted' }, '—');
      switch (Q.type) {
        case 'multiple_choice': {
          const text = Q.options[LETTERS.indexOf(answer)] ?? '';
          return el('span', {}, `${answer}. ${text}`, mark(Q, answer));
        }
        case 'word_answer': return el('span', {}, answer, mark(Q, answer));
        case 'discussion': return el('span', { class: 'reply-text' }, answer);
        case 'click_target': return el('span', {}, plural(parseClicks(answer).length, 'tap'));
        case 'file_upload': return el('button', { type: 'button', class: 'link', onClick: () => openFile(answer) }, 'Open file');
        default: return el('span', {}, answer);
      }
    }
    function mark(Q, answer) {
      if (!hasCorrectAnswer(Q, data.key)) return null;
      return isCorrect(Q, answer, data.key)
        ? el('span', { class: 'mark ok', title: 'Correct' }, ' ✓')
        : el('span', { class: 'mark no', title: 'Not correct' }, ' ✗');
    }

    async function saveScore(studentId, raw, input) {
      const Q = q();
      let error;
      if (raw === '') {
        ({ error } = await supabase.from('score_overrides').delete().eq('question_id', Q.id).eq('student_id', studentId));
        if (!error) data.overrides.delete(studentId);
      } else {
        const points = Number(raw);
        if (!(points >= 0)) { input.classList.add('invalid'); return; }
        ({ error } = await supabase.from('score_overrides').upsert(
          { question_id: Q.id, student_id: studentId, points, updated_at: new Date().toISOString() },
          { onConflict: 'question_id,student_id' }));
        if (!error) data.overrides.set(studentId, points);
      }
      if (error) { input.classList.add('invalid'); input.title = error.message; return; }
      input.classList.remove('invalid');
      drawTiles();
      if (gradingTable.contains(document.activeElement)) gradingDirty = true; else drawGrading(true);
    }

    function drawGrading(force) {
      if (!force && gradingTable.contains(document.activeElement)) { gradingDirty = true; return; }
      gradingDirty = false;
      const Q = q();
      const max = maxPoints(Q, data.key);
      const answerOf = new Map(data.responses.map((r) => [r.student_id, r.answer]));
      gradingTitle.textContent = `Responses & scores (${data.responses.length})`;
      const rows = state.roster
        .filter((r) => gradingFilter === 'all' || (gradingFilter === 'answered') === answerOf.has(r.id))
        .filter((r) => !gradingSearch || r.name.toLowerCase().includes(gradingSearch));
      if (!state.roster.length) {
        setChildren(gradingTable, el('p', { class: 'muted pad' }, 'No students on the roster yet. Import them on the Students tab.'));
        return;
      }
      setChildren(gradingTable, el('div', { class: 'table-wrap' }, el('table', { class: 'grade-table' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Student'), el('th', {}, 'Answer'), el('th', { class: 'num' }, 'Score'))),
        el('tbody', {}, rows.map((r) => {
          const overridden = data.overrides.has(r.id);
          const input = el('input', {
            type: 'number', min: '0', step: 'any', class: `score-input${overridden ? ' edited' : ''}`,
            value: formatPoints(scoreOf(r.id, answerOf)), 'aria-label': `Score for ${r.name}`,
            title: overridden ? 'Score you set by hand' : 'Automatic score',
            onChange: (e) => saveScore(r.id, e.target.value.trim(), e.target),
            onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
          });
          return el('tr', {},
            el('td', { class: 'name' }, r.name),
            el('td', { class: 'answer' }, answerCell(Q, answerOf.get(r.id))),
            el('td', { class: 'num score-cell' },
              input, el('span', { class: 'muted' }, ` / ${formatPoints(max)}`),
              overridden ? el('button', {
                type: 'button', class: 'icon-button tiny', title: 'Go back to the automatic score', 'aria-label': `Reset ${r.name}'s score`,
                onClick: () => saveScore(r.id, '', input).then(() => drawGrading(true)),
              }, '↺') : null));
        })))),
      rows.length ? null : el('p', { class: 'muted pad' }, 'No students match.'));
    }

    async function closeIt() {
      const { error } = await supabase.from('questions').update({ is_open: false }).eq('id', qid);
      if (error) { alert(error.message); return; }
      loadTree();
    }

    async function removeIt() {
      const Q = q();
      const n = data.responses.length;
      if (!confirm(n ? `Delete this question? Its ${plural(n, 'answer')} will be deleted too. This can't be undone.` : 'Delete this question?')) return;
      const { error } = await supabase.from('questions').delete().eq('id', Q.id);
      if (error) { alert(error.message); return; }
      await removeFiles([Q], data.responses);
      state.selection = { kind: 'session', id: Q.session_id };
      await loadTree();
      renderDetail();
    }

    update();
    reload();
    return { update, reload, stop() {} };
  }

  function bars(items, total) {
    return el('ul', { class: 'option-results' },
      items.map(({ label, n, correct }) => {
        const pct = total ? Math.round((n / total) * 100) : 0;
        return el('li', { class: correct ? 'correct' : '' },
          el('span', { class: 'bar', style: `width:${pct}%` }),
          el('span', { class: 'label' }, label, correct ? ' ✓' : ''),
          el('span', { class: 'count' }, `${n} · ${pct}%`));
      }));
  }

  // ------------------------------------------------------- add a question
  function addQuestionForm(sessionId) {
    let type = 'multiple_choice';
    const message = el('div');
    const prompt = el('textarea', { id: 'q-prompt', rows: '2', required: true });
    const options = el('textarea', { id: 'q-options', rows: '4', placeholder: 'One answer choice per line, e.g.\nFixed ratio\nVariable ratio\nFixed interval\nVariable interval' });
    const correct = el('select', { id: 'q-correct' });
    const accepted = el('textarea', { id: 'q-accepted', rows: '2', placeholder: 'One accepted answer per line (optional)' });
    const image = el('input', { type: 'file', id: 'q-image', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    const clicks = el('select', { id: 'q-clicks', class: 'compact' }, [1, 2, 3, 4, 5].map((n) => el('option', { value: String(n) }, plural(n, 'tap'))));
    const part = el('input', { type: 'number', id: 'q-part', min: '0', step: '0.5', value: '0.5', class: 'num' });
    const corr = el('input', { type: 'number', id: 'q-corr', min: '0', step: '0.5', value: '0.5', class: 'num' });
    const picker = el('div', { class: 'type-picker', role: 'group', 'aria-label': 'Question type' });
    const fields = el('div');
    const pointsRow = el('div', { class: 'points-grid' });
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
      discussion: 'Students write a reply (up to 1000 characters). The projector shows replies as they come in, newest first, without names.',
      click_target: 'Students tap on your image. Results show as a heat map on top of it.',
      file_upload: 'Students upload a photo or PDF (photos are shrunk to save space). You open them here, with names; they\'re never shown when presenting.',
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
      }, el('span', { class: 'picker-icon' }, icon(t.icon)), t.label)));
      prompt.placeholder = PLACEHOLDERS[type];
      const canKey = type === 'multiple_choice' || type === 'word_answer';
      if (type === 'multiple_choice') {
        updateCorrectChoices();
        setChildren(fields,
          el('label', { for: 'q-options' }, 'Answer choices (one per line)'), options,
          el('label', { for: 'q-correct' }, 'Correct answer'), correct);
      } else if (type === 'word_answer') {
        setChildren(fields, el('p', { class: 'hint' }, HELP[type]),
          el('label', { for: 'q-accepted' }, 'Accepted answers'), accepted);
      } else if (type === 'click_target') {
        setChildren(fields,
          el('p', { class: 'hint' }, HELP[type]),
          el('label', { for: 'q-image' }, 'Image'), image,
          el('label', { for: 'q-clicks' }, 'Taps per student'), clicks);
      } else {
        setChildren(fields, el('p', { class: 'hint' }, HELP[type]));
      }
      setChildren(pointsRow,
        el('div', {}, el('label', { for: 'q-part' }, 'Points for answering'), part),
        canKey ? el('div', {}, el('label', { for: 'q-corr' }, 'Points for a correct answer'), corr) : null);
      message.replaceChildren();
    }

    const form = el('form', {
      class: 'card add-question',
      async onSubmit(event) {
        event.preventDefault();
        const existing = questionsOf(sessionId);
        const row = {
          session_id: sessionId,
          position: Math.max(0, ...existing.map((q) => q.position)) + 1,
          prompt: prompt.value.trim(),
          type,
          options: [],
          participation_points: Number(part.value),
          correctness_points: Number(corr.value),
        };
        if (!row.prompt) { prompt.focus(); return; }
        if (!(row.participation_points >= 0) || !(row.correctness_points >= 0)) {
          showMessage(message, 'Points must be 0 or more.', 'error');
          return;
        }
        let key = '';
        if (type === 'multiple_choice') {
          const choices = optionLines();
          if (choices.length < 2) { showMessage(message, 'Give at least 2 answer choices, one per line.', 'error'); return; }
          if (choices.length > MAX_OPTIONS) { showMessage(message, `Use at most ${MAX_OPTIONS} answer choices.`, 'error'); return; }
          row.options = choices;
          key = correct.value;
        } else if (type === 'word_answer') {
          key = [...new Set(accepted.value.split('\n').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean))].join('\n');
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
          if (key) {
            const { error: keyError } = await supabase.from('answer_keys').insert({ question_id: data.id, correct_answer: key });
            if (keyError) showMessage(message, `Question saved, but the correct answer wasn't: ${keyError.message}`, 'error');
          }
          prompt.value = '';
          options.value = '';
          accepted.value = '';
          image.value = '';
          updateCorrectChoices();
          if (!message.querySelector('.error')) showMessage(message, 'Question added.', 'ok');
          await loadTree();
          detail?.reload();
          prompt.focus();
        } finally {
          submit.disabled = false;
        }
      },
    },
    el('h3', { style: 'margin-top:0' }, 'Add a question'),
    picker,
    el('label', { for: 'q-prompt' }, 'Question'),
    prompt,
    fields,
    pointsRow,
    submit,
    message);
    renderType();
    return form;
  }

  // ------------------------------------------------------------------ start
  Promise.all([loadRoster(), loadTree()]).then(() => detail?.update());

  return {
    stop() {
      stopped = true;
      stopListening();
      clearTimeout(treeTimer);
      clearTimeout(detailTimer);
      supabase.removeChannel(channel);
    },
  };
}
