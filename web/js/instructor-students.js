// Instructor Students tab: the roster (from a Canvas gradebook export), who
// has signed in, unlinking, and the course's settings (name, term, which
// student email domains can join).
import { supabase, el, setChildren, showMessage } from './common.js';
import { parseCanvasGradebook } from './canvas-csv.js';
import { linkDays } from './instructor-gradebook.js';
import { icon } from './questions.js';

const CAMPUSES = ['UC Merced', 'CSU Stanislaus', 'Modesto Junior College'];

export function parseDomains(text) {
  return [...new Set(
    text.split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
  )];
}

export function newCourseForm(onCreated) {
  const message = el('div');
  const name = el('input', { type: 'text', id: 'course-name', required: true, placeholder: 'e.g. PSY 001 Intro to Psychology' });
  const campus = el('input', { type: 'text', id: 'course-campus', required: true, list: 'campus-list', placeholder: 'e.g. UC Merced' });
  const term = el('input', { type: 'text', id: 'course-term', required: true, placeholder: 'e.g. Spring 2027' });
  const domains = el('input', { type: 'text', id: 'course-domains', placeholder: 'e.g. ucmerced.edu' });
  return el('form', {
    async onSubmit(event) {
      event.preventDefault();
      const { data, error } = await supabase.from('courses').insert({
        name: name.value.trim(),
        campus: campus.value.trim(),
        term: term.value.trim(),
        email_domains: parseDomains(domains.value),
      }).select('id').single();
      if (error) { showMessage(message, error.message, 'error'); return; }
      onCreated(data.id);
    },
  },
    el('div', { class: 'grid' },
      el('div', {}, el('label', { for: 'course-name' }, 'Course name'), name),
      el('div', {}, el('label', { for: 'course-campus' }, 'Campus'), campus,
        el('datalist', { id: 'campus-list' }, CAMPUSES.map((c) => el('option', { value: c })))),
      el('div', {}, el('label', { for: 'course-term' }, 'Term'), term),
      el('div', {}, el('label', { for: 'course-domains' }, 'Student email domains'), domains),
    ),
    el('p', { class: 'small' }, 'Students can join this course only if their email ends in one of these domains. Separate several with commas. You can change this later.'),
    el('button', { type: 'submit' }, 'Create course'),
    message,
  );
}

export function studentsView({ course, container, onCourseChanged }) {
  let roster = [];
  let filter = 'all';
  let search = '';
  let sort = { key: 'name', dir: 1 };

  const importSlot = el('div');
  const tableSlot = el('div', { class: 'card flush' }, el('p', { class: 'muted pad' }, 'Loading roster…'));
  const summarySlot = el('div');
  const searchInput = el('input', {
    type: 'search', placeholder: 'Search students', 'aria-label': 'Search students', class: 'search',
    onInput: (e) => { search = e.target.value.trim().toLowerCase(); drawTable(); },
  });
  const filterSelect = el('select', {
    'aria-label': 'Show', class: 'compact',
    onChange: (e) => { filter = e.target.value; drawTable(); },
  },
  el('option', { value: 'all' }, 'All students'),
  el('option', { value: 'in' }, 'Signed in'),
  el('option', { value: 'out' }, 'Not signed in yet'));

  setChildren(container,
    el('div', { class: 'i-page' },
      el('p', { class: 'banner' },
        'Your roster comes from a Canvas gradebook export. Import it again whenever students add or drop; nobody is removed, and students who already signed in stay linked.'),
      summarySlot,
      el('div', { class: 'toolbar between' },
        el('div', { class: 'toolbar' }, filterSelect, el('div', { class: 'search-wrap', style: 'width:260px' }, icon('search'), searchInput)),
        el('button', {
          type: 'button',
          onClick: () => { importSlot.firstChild ? importSlot.replaceChildren() : importSlot.replaceChildren(importCard()); },
        }, 'Import roster from Canvas')),
      importSlot,
      tableSlot,
      settingsCard()),
  );

  async function load() {
    const { data, error } = await supabase
      .from('roster')
      .select('id, name, section, sis_user_id, sis_login_id, auth_user_id, linked_at')
      .eq('course_id', course.id)
      .order('name');
    if (error) { showMessage(tableSlot, error.message, 'error'); return; }
    roster = data;
    drawSummary();
    drawTable();
  }

  function drawSummary() {
    const linked = roster.filter((r) => r.auth_user_id).length;
    setChildren(summarySlot, el('div', { class: 'card summary-bar' },
      el('div', {}, el('strong', {}, `${linked} of ${roster.length}`), ' students have signed in'),
      el('div', { class: 'chips' },
        el('span', { class: 'chip ok' }, `${linked} signed in`),
        el('span', { class: `chip ${roster.length - linked ? 'warn' : ''}` }, `${roster.length - linked} not yet`))));
  }

  function drawTable() {
    if (!roster.length) {
      setChildren(tableSlot, el('div', { class: 'empty' },
        el('h2', {}, 'No students yet'),
        el('p', {}, 'Import a Canvas gradebook export to add your roster.')));
      return;
    }
    const value = {
      status: (r) => (r.auth_user_id ? 0 : 1),
      name: (r) => r.name.toLowerCase(),
      login: (r) => (r.sis_login_id ?? '').toLowerCase(),
      id: (r) => r.sis_user_id ?? '',
      section: (r) => r.section ?? '',
      linked: (r) => r.linked_at ?? '',
    };
    const rows = roster
      .filter((r) => filter === 'all' || (filter === 'in') === !!r.auth_user_id)
      .filter((r) => !search || [r.name, r.sis_login_id, r.sis_user_id].some((v) => (v ?? '').toLowerCase().includes(search)))
      .sort((a, b) => {
        const x = value[sort.key](a);
        const y = value[sort.key](b);
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name);
      });

    const th = (key, label) => el('th', { 'aria-sort': sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : null },
      el('button', {
        type: 'button', class: `th-sort${sort.key === key ? ' active' : ''}`,
        onClick() { sort = { key, dir: sort.key === key ? -sort.dir : 1 }; drawTable(); },
      }, label, sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''));

    setChildren(tableSlot,
      el('div', { class: 'table-wrap' }, el('table', { class: 'roster-table' },
        el('thead', {}, el('tr', {},
          th('status', 'Status'), th('name', 'Student name'), th('login', 'SIS Login ID'),
          th('id', 'Student ID'), th('section', 'Section'), th('linked', 'Signed in'), el('th', {}, ''))),
        el('tbody', {}, rows.map((r) => el('tr', {},
          el('td', {}, r.auth_user_id
            ? el('span', { class: 'status-dot ok', title: 'Signed in' }, '✓')
            : el('span', { class: 'status-dot', title: 'Not signed in yet' }, '–')),
          el('td', { class: 'name' }, r.name),
          el('td', {}, r.sis_login_id ?? ''),
          el('td', {}, r.sis_user_id ?? ''),
          el('td', {}, r.section ?? ''),
          el('td', { class: 'muted' }, r.linked_at ? new Date(r.linked_at).toLocaleDateString() : '—'),
          el('td', {}, r.auth_user_id
            ? el('button', {
                type: 'button', class: 'quiet small-button',
                async onClick() {
                  if (!confirm(`Unlink ${r.name}? They'll need to sign in and link again.`)) return;
                  const { error } = await supabase.from('roster')
                    .update({ auth_user_id: null, linked_at: null }).eq('id', r.id);
                  if (error) { alert(error.message); return; }
                  load();
                },
              }, 'Unlink')
            : null),
        ))))),
      rows.length ? null : el('p', { class: 'muted pad' }, 'No students match.'),
    );
  }

  function importCard() {
    const message = el('div');
    const preview = el('div');
    const fileInput = el('input', { type: 'file', id: 'roster-file', accept: '.csv,text/csv' });

    fileInput.addEventListener('change', async () => {
      preview.replaceChildren();
      message.replaceChildren();
      const file = fileInput.files[0];
      if (!file) return;
      let parsed;
      try {
        parsed = parseCanvasGradebook(await file.text());
      } catch (err) {
        showMessage(message, err.message, 'error');
        return;
      }
      const { students, skipped, hasSisLogin, hasSisUser, assignments } = parsed;
      if (students.length === 0) {
        showMessage(message, 'No students found in this file.', 'error');
        return;
      }
      const button = el('button', { type: 'button' }, `Import ${students.length} students`);
      button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = 'Importing…';
        const rows = students.map((s) => ({ ...s, course_id: course.id }));
        for (let i = 0; i < rows.length; i += 500) {
          const { error } = await supabase.from('roster')
            .upsert(rows.slice(i, i + 500), { onConflict: 'course_id,canvas_user_id' });
          if (error) {
            showMessage(message, `Import stopped: ${error.message}`, 'error');
            button.disabled = false;
            button.textContent = `Import ${students.length} students`;
            return;
          }
        }
        // Class days exported to Canvas get their assignment's ID from this
        // file's headers, so re-exporting a day updates the same assignment.
        let linked = '';
        const { data: days } = await supabase.from('class_sessions').select('id, canvas_column')
          .eq('course_id', course.id).not('canvas_column', 'is', null);
        const done = days?.length ? await linkDays(days, assignments).catch(() => []) : [];
        if (done.length) linked = ` Linked ${done.length} exported class day${done.length === 1 ? '' : 's'} to ${done.length === 1 ? 'its' : 'their'} Canvas assignment${done.length === 1 ? '' : 's'}.`;
        preview.replaceChildren();
        fileInput.value = '';
        showMessage(message, `Imported ${students.length} students. Students already on the roster were updated; nobody was removed.${linked}`, 'ok');
        load();
      });
      setChildren(preview,
        el('p', {}, `Found ${students.length} students in `, el('strong', {}, file.name), '.'),
        skipped.length ? el('p', { class: 'small' }, `Skipped: ${skipped.join('; ')}`) : null,
        !hasSisLogin ? el('p', { class: 'message error' }, 'This file has no "SIS Login ID" column, so students can\'t be matched by email automatically. They\'ll need to type their student ID.') : null,
        !hasSisUser ? el('p', { class: 'message error' }, 'This file has no "SIS User ID" column, so students can\'t link by typing their student ID.') : null,
        button,
      );
    });

    return el('div', { class: 'card' },
      el('h3', { style: 'margin-top:0' }, 'Import roster from Canvas'),
      el('p', { class: 'small', style: 'margin-top:0' }, 'In Canvas: Grades › Export › Export Entire Gradebook, then choose the downloaded .csv file here.'),
      fileInput,
      preview,
      message,
    );
  }

  function settingsCard() {
    const message = el('div');
    const name = el('input', { type: 'text', id: 'edit-name', value: course.name, required: true });
    const campus = el('input', { type: 'text', id: 'edit-campus', value: course.campus, required: true, list: 'campus-list-edit' });
    const term = el('input', { type: 'text', id: 'edit-term', value: course.term, required: true });
    const domains = el('input', { type: 'text', id: 'edit-domains', value: course.email_domains.join(', '), placeholder: 'e.g. ucmerced.edu' });
    const radius = el('input', { type: 'number', id: 'edit-radius', min: '25', max: '5000', step: '25', required: true, value: String(course.geofence_radius_m ?? 200), class: 'num' });
    return el('form', {
      class: 'card',
      async onSubmit(event) {
        event.preventDefault();
        const email_domains = parseDomains(domains.value);
        const { error } = await supabase.from('courses').update({
          name: name.value.trim(), campus: campus.value.trim(), term: term.value.trim(), email_domains,
          geofence_radius_m: Math.round(Number(radius.value)),
        }).eq('id', course.id);
        if (error) { showMessage(message, error.message, 'error'); return; }
        await onCourseChanged();
      },
    },
      el('h3', { style: 'margin-top:0' }, 'Course settings'),
      el('div', { class: 'grid' },
        el('div', {}, el('label', { for: 'edit-name' }, 'Course name'), name),
        el('div', {}, el('label', { for: 'edit-campus' }, 'Campus'), campus,
          el('datalist', { id: 'campus-list-edit' }, CAMPUSES.map((c) => el('option', { value: c })))),
        el('div', {}, el('label', { for: 'edit-term' }, 'Term'), term),
        el('div', {}, el('label', { for: 'edit-domains' }, 'Student email domains'), domains),
        el('div', {}, el('label', { for: 'edit-radius' }, 'Attendance area (meters around you)'), radius)),
      course.email_domains.length === 0
        ? el('p', { class: 'message error' }, 'No email domains set, so no students can join this course yet.')
        : el('p', { class: 'small' }, `Students with ${course.email_domains.map((d) => '@' + d).join(' or ')} emails can join.`),
      el('p', { class: 'small' },
        'When you take attendance, students count as in the room if their phone\'s location circle touches this area around your location. ',
        'Phones are often off by 50 to 150 m indoors, so keep it wide. A change applies the next time you start attendance.'),
      el('button', { type: 'submit' }, 'Save settings'),
      message,
    );
  }

  load();
  return { stop() {} };
}
