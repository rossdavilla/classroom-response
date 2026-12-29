// Instructor Exams tab: create an exam, open and close its camera, see who is
// recording, and look through each student's photos. "Received" times are the
// server's, so they don't depend on a phone's clock.
import { supabase, el, setChildren, showMessage } from './common.js';
import { fetchAll } from './questions.js';

const BUCKET = 'exam-photos';
const QUIET_MS = 90 * 1000;  // no photo for this long while recording: flag it
const HOLE_MS = 60 * 1000;   // photos come at most 30 s apart, so a longer hole needs a reason
const REASONS = {
  left: 'left the page, or the screen turned off', frozen: 'picture frozen or camera covered',
  camera: 'camera stopped', storage: 'phone out of space', closed: 'page closed or reloaded',
};
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const mins = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const size = (bytes) => (bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Times with no photos that the phone didn't report. photos: [{ at }] in order.
export function unexplained(photos, gaps, start, end) {
  const times = [start, ...photos.map((p) => p.at), end];
  const holes = [];
  for (let i = 1; i < times.length; i++) {
    const from = times[i - 1], to = times[i];
    const reported = gaps.reduce((sum, g) => sum + Math.max(0, Math.min(to, g.to) - Math.max(from, g.from)), 0);
    if (to - from - reported > HOLE_MS) holes.push({ from, to });
  }
  return holes;
}

export function examsView({ course, container }) {
  let exams = [];
  let selected = null;   // exam id
  let student = null;    // roster id whose photos are open
  let rows = [];
  let stopped = false;
  const message = el('div');
  const listSlot = el('div');
  const detailSlot = el('div');
  const exam = () => exams.find((e) => e.id === selected) ?? null;
  const fail = (error) => showMessage(message, error.message, 'error');

  const title = el('input', { type: 'text', id: 'exam-title', required: true, maxlength: '120', placeholder: 'e.g. Exam 1' });
  setChildren(container, el('div', { class: 'i-page' },
    el('p', { class: 'banner' },
      'Students open ', el('strong', {}, 'poll.ravilla.org/exam'), ' on a phone propped beside them. It works only while an exam is open here. ',
      el('strong', {}, 'Get campus approval before using this with real students: '),
      'your current approval covers participation and attendance, not photos.'),
    el('form', { class: 'card', async onSubmit(event) {
      event.preventDefault();
      const { data, error } = await supabase.from('exams').insert({ course_id: course.id, title: title.value.trim() }).select('id').single();
      if (error) { fail(error); return; }
      title.value = ''; selected = data.id; student = null;
      await load();
    } },
      el('label', { for: 'exam-title', style: 'margin-top:0' }, 'New exam'),
      el('div', { class: 'toolbar', style: 'flex-wrap:nowrap' }, title, el('button', { type: 'submit' }, 'Create'))),
    message, listSlot, detailSlot));

  async function load() {
    const { data, error } = await supabase.from('exams').select('*').eq('course_id', course.id).order('created_at', { ascending: false });
    if (stopped) return;
    if (error) { fail(error); return; }
    exams = data;
    if (!exam()) { selected = exams[0]?.id ?? null; student = null; }
    drawList();
    await loadDetail();
  }

  const badge = (e) => (e.is_open ? el('span', { class: 'badge open' }, 'Open')
    : el('span', { class: `badge ${e.opened_at ? 'closed' : 'draft'}` }, e.opened_at ? 'Closed' : 'Not opened yet'));

  function drawList() {
    if (!exams.length) {
      setChildren(listSlot, el('div', { class: 'card empty' }, el('h2', {}, 'No exams yet'), el('p', {}, 'Create one above. Students see it once you open it.')));
      return;
    }
    setChildren(listSlot, el('div', { class: 'course-chips', 'aria-label': 'Exams' }, exams.map((e) => el('button', {
      type: 'button', class: e.id === selected ? 'active' : '', 'aria-pressed': String(e.id === selected),
      onClick() { selected = e.id; student = null; message.replaceChildren(); drawList(); setChildren(detailSlot); loadDetail(); },
    }, e.title))));
  }

  async function loadDetail() {
    const e = exam();
    if (!e) { setChildren(detailSlot); return; }
    if (student) return; // don't redraw while someone's photos are being looked at
    try {
      const [roster, recordings, progress] = await Promise.all([
        fetchAll(() => supabase.from('roster').select('id, name').eq('course_id', course.id).order('name').order('id')),
        fetchAll(() => supabase.from('exam_recordings').select('id, student_id, started_at, ended_at, exam_gaps(from_at, to_at, reason)').eq('exam_id', e.id).order('id')),
        supabase.rpc('exam_progress', { p_exam_id: e.id }).then(({ data, error }) => { if (error) throw error; return data; }),
      ]);
      if (stopped || e.id !== selected || student) return;
      const recs = new Map(recordings.map((r) => [r.student_id, r]));
      const prog = new Map(progress.map((p) => [p.student_id, p]));
      rows = roster.map((r) => ({ ...r, rec: recs.get(r.id) ?? null, prog: prog.get(r.id) ?? null }));
      drawDetail(e);
    } catch (error) { if (!stopped) fail(error); }
  }

  function state(e, r) {
    if (!r.rec) return { rank: 3, node: el('span', { class: 'muted' }, 'Not started') };
    if (r.rec.ended_at) return { rank: 2, node: el('span', { class: 'badge correct' }, '✓ Finished') };
    if (!e.is_open) return { rank: 0, node: el('span', { class: 'badge absent' }, 'Never finished') };
    const last = Date.parse(r.prog?.last_photo_at ?? r.rec.started_at);
    if (Date.now() - last > QUIET_MS) return { rank: 0, node: el('span', { class: 'badge absent' }, `No photos for ${mins(Date.now() - last)}`) };
    return { rank: 1, node: el('span', { class: 'badge open' }, 'Recording') };
  }

  function drawDetail(e) {
    const bytes = rows.reduce((sum, r) => sum + Number(r.prog?.bytes ?? 0), 0);
    const photos = rows.reduce((sum, r) => sum + (r.prog?.photos ?? 0), 0);
    const started = rows.filter((r) => r.rec).length;
    const list = rows.map((r) => ({ ...r, state: state(e, r) })).sort((a, b) => a.state.rank - b.state.rank || a.name.localeCompare(b.name));
    setChildren(detailSlot,
      el('div', { class: 'card summary-bar' },
        el('div', {}, el('strong', {}, e.title), ' ', badge(e), el('div', { class: 'hint' },
          `${started} of ${rows.length} students started · ${plural(photos, 'photo')} · ${size(bytes)}`)),
        el('div', { class: 'toolbar' },
          el('button', { type: 'button', async onClick() {
            if (e.is_open && !confirm(`Close ${e.title}? Every student's camera turns off within about 30 seconds.`)) return;
            const { error } = await supabase.from('exams').update({ is_open: !e.is_open }).eq('id', e.id);
            if (error) { fail(error); return; }
            load();
          } }, e.is_open ? 'Close exam' : e.opened_at ? 'Reopen exam' : 'Open exam'),
          e.is_open ? null : photos
            ? el('button', { type: 'button', class: 'secondary', onClick: (ev) => deletePhotos(e, photos, ev.currentTarget) }, 'Delete all photos')
            : el('button', { type: 'button', class: 'secondary', async onClick() {
                if (!confirm(`Delete ${e.title}? This can't be undone.`)) return;
                const { error } = await supabase.from('exams').delete().eq('id', e.id);
                if (error) { fail(error); return; }
                load();
              } }, 'Delete exam'))),
      el('div', { class: 'card flush' }, rows.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'roster-table' },
        el('thead', {}, el('tr', {}, ['Student', 'Status', 'Photos', 'Last received', 'Interruptions', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, list.map((r) => el('tr', {},
          el('td', { class: 'name' }, r.name),
          el('td', {}, r.state.node),
          el('td', {}, r.prog?.photos ?? (r.rec ? 0 : '—')),
          el('td', { class: 'muted' }, r.prog ? clock(r.prog.last_photo_at) : '—'),
          el('td', {}, r.rec ? r.rec.exam_gaps.length || 'None' : '—'),
          el('td', {}, r.rec ? el('button', { type: 'button', class: 'quiet small-button', onClick: () => openStudent(e, r) }, 'View photos') : null))))))
        : el('p', { class: 'muted pad' }, 'No students on this roster yet. Import it on the Students tab.')));
  }

  async function listPhotos(e, id) {
    const found = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase.storage.from(BUCKET).list(`${e.id}/${id}`, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
      if (error) throw error;
      found.push(...data.map((f) => ({ path: `${e.id}/${id}/${f.name}`, at: Number(f.name.slice(0, 13)), received: Date.parse(f.created_at) })));
      if (data.length < 1000) return found;
    }
  }

  async function openStudent(e, r) {
    student = r.id;
    const back = el('button', { type: 'button', class: 'quiet', onClick() { student = null; loadDetail(); } }, '‹ All students');
    setChildren(detailSlot, back, el('div', { class: 'card' }, el('p', {}, 'Loading photos…')));
    try {
      const photos = await listPhotos(e, r.id);
      const urls = new Map();
      for (let i = 0; i < photos.length; i += 200) {
        const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(photos.slice(i, i + 200).map((p) => p.path), 3600);
        if (error) throw error;
        data.forEach((d) => urls.set(d.path, d.signedUrl));
      }
      if (stopped || student !== r.id) return;
      const gaps = r.rec.exam_gaps.map((g) => ({ from: Date.parse(g.from_at), to: Date.parse(g.to_at), reason: g.reason }));
      const start = Date.parse(r.rec.started_at);
      const end = Date.parse(r.rec.ended_at ?? e.closed_at ?? new Date().toISOString());
      const lines = [
        ...gaps.map((g) => ({ from: g.from, text: `${clock(g.from)} to ${clock(g.to)} (${mins(g.to - g.from)}): ${REASONS[g.reason]}` })),
        ...unexplained(photos, gaps, start, end).map((g) => ({ from: g.from, bad: true, text: `${clock(g.from)} to ${clock(g.to)} (${mins(g.to - g.from)}): no photos, and the phone gave no reason` })),
      ].sort((a, b) => a.from - b.from);
      const late = photos.filter((p) => p.received - p.at > 120000).length;
      setChildren(detailSlot, back, el('div', { class: 'card' },
        el('h2', {}, r.name),
        el('p', { class: 'muted' }, `${e.title} · started ${clock(start)}${r.rec.ended_at ? `, finished ${clock(end)}` : ', never pressed Finish'} · ${plural(photos.length, 'photo')}`),
        el('h3', {}, 'Interruptions'),
        lines.length ? el('ul', {}, lines.map((l) => el('li', {}, l.bad ? el('strong', {}, l.text) : l.text))) : el('p', {}, 'None.'),
        late ? el('p', { class: 'message info' }, `${plural(late, 'photo')} arrived more than 2 minutes after being taken, usually because the phone lost its internet connection.`) : null,
        el('h3', {}, 'Photos'),
        photos.length ? el('div', { class: 'photo-sheet' }, photos.map((p, i) => el('button', {
          type: 'button', 'aria-label': `Enlarge photo from ${clock(p.at)}`, onClick: () => enlarge(photos, urls, i),
        }, el('img', { src: urls.get(p.path), alt: '', loading: 'lazy' }), el('span', {}, clock(p.at))))) : el('p', { class: 'muted' }, 'No photos.')));
    } catch (error) { if (!stopped) fail(error); }
  }

  function enlarge(photos, urls, i) {
    const img = el('img', { alt: '' });
    const label = el('p', {});
    const draw = () => { img.src = urls.get(photos[i].path); label.textContent = `${clock(photos[i].at)} · ${i + 1} of ${photos.length}`; };
    const move = (d) => { i = Math.min(photos.length - 1, Math.max(0, i + d)); draw(); };
    const box = el('dialog', { class: 'photo-box', 'aria-label': 'Photo', onKeydown(e) { if (e.key === 'ArrowLeft') move(-1); if (e.key === 'ArrowRight') move(1); }, onClose: () => box.remove() },
      img, label, el('div', { class: 'toolbar' },
        el('button', { type: 'button', class: 'secondary', onClick: () => move(-1) }, '‹ Earlier'),
        el('button', { type: 'button', class: 'secondary', onClick: () => move(1) }, 'Later ›'),
        el('button', { type: 'button', onClick: () => box.close() }, 'Close')));
    draw(); document.body.append(box); box.showModal();
  }

  async function deletePhotos(e, count, button) {
    if (!confirm(`Permanently delete all ${plural(count, 'photo')} from ${e.title}? This can't be undone. The list of who recorded and their interruptions stays.`)) return;
    button.disabled = true; button.textContent = 'Deleting…';
    try {
      for (const r of rows.filter((x) => x.prog)) {
        const paths = (await listPhotos(e, r.id)).map((p) => p.path);
        for (let i = 0; i < paths.length; i += 500) {
          const { error } = await supabase.storage.from(BUCKET).remove(paths.slice(i, i + 500));
          if (error) throw error;
        }
      }
      showMessage(message, `Photos from ${e.title} were deleted.`, 'ok');
    } catch (error) { fail(error); }
    load();
  }

  load();
  const timer = setInterval(() => { if (document.visibilityState === 'visible' && exam()?.is_open) loadDetail(); }, 15000);
  return { stop() { stopped = true; clearInterval(timer); } };
}
