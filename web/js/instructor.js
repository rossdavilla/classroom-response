import { supabase, el, setChildren, showMessage, renderLogin, signOut } from './common.js';
import { parseCanvasGradebook } from './canvas-csv.js';
import { pollsCard } from './polls-admin.js';

const app = document.getElementById('app');
const CAMPUSES = ['UC Merced', 'CSU Stanislaus', 'Modesto Junior College'];

let session = null;
let courses = [];
let selectedId = null;

async function start() {
  const { data } = await supabase.auth.getSession();
  if (data.session) {
    await signedIn(data.session);
  } else {
    app.classList.replace('wide', 'narrow');
    renderLogin(app, {
      heading: 'Monocle instructor sign-in',
      intro: 'We\'ll email you a code; no password needed.',
      onSignedIn: signedIn,
    });
  }
}

async function signedIn(newSession) {
  session = newSession;
  app.classList.replace('narrow', 'wide');

  const { data: me, error } = await supabase.from('instructors').select('name').maybeSingle();
  if (error || !me) {
    app.classList.replace('wide', 'narrow');
    app.replaceChildren(el('div', { class: 'card' },
      el('h1', {}, 'Not set up as an instructor'),
      el('p', {}, 'You\'re signed in, but this account isn\'t on the instructor list yet.'),
      el('p', { class: 'small' }, 'Email: ', session.user.email),
      el('p', { class: 'small' }, 'User ID: ', session.user.id),
      el('button', { type: 'button', class: 'secondary', onClick: signOut }, 'Sign out'),
    ));
    return;
  }

  await loadCourses();
  render();
}

async function loadCourses() {
  const { data, error } = await supabase
    .from('courses')
    .select('id, name, campus, term, email_domains, created_at')
    .order('created_at');
  if (error) throw error;
  courses = data;
  if (!courses.some((c) => c.id === selectedId)) selectedId = courses[0]?.id ?? null;
}

function parseDomains(text) {
  return [...new Set(
    text.split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
  )];
}

function render() {
  const course = courses.find((c) => c.id === selectedId) ?? null;
  setChildren(app,
    el('div', { class: 'card toolbar' },
      el('h1', { style: 'margin:0;flex:1' }, 'Monocle · Instructor'),
      el('span', { class: 'muted' }, session.user.email),
      el('button', { type: 'button', class: 'secondary', onClick: signOut }, 'Sign out')),
    coursesCard(),
    course ? pollsCard(course) : null,
    course ? courseCard(course) : null,
  );
}

function coursesCard() {
  const formSlot = el('div');
  const tabs = el('div', { class: 'toolbar course-tabs' },
    courses.map((c) => el('button', {
      type: 'button',
      class: c.id === selectedId ? 'active' : '',
      onClick: () => { selectedId = c.id; render(); },
    }, `${c.name} · ${c.term}`)),
    el('button', { type: 'button', class: 'secondary', onClick: () => formSlot.replaceChildren(newCourseForm()) }, '+ New course'),
  );
  return el('div', { class: 'card' },
    el('h2', {}, 'Courses'),
    courses.length === 0 ? el('p', {}, 'No courses yet. Create one to import a roster.') : null,
    tabs,
    formSlot,
  );
}

function newCourseForm() {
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
      selectedId = data.id;
      await loadCourses();
      render();
    },
  },
    el('div', { class: 'grid' },
      el('div', {}, el('label', { for: 'course-name' }, 'Course name'), name),
      el('div', {}, el('label', { for: 'course-campus' }, 'Campus'), campus,
        el('datalist', { id: 'campus-list' }, CAMPUSES.map((c) => el('option', { value: c })))),
      el('div', {}, el('label', { for: 'course-term' }, 'Term'), term),
      el('div', {}, el('label', { for: 'course-domains' }, 'Student email domains'), domains),
    ),
    el('p', { class: 'small' }, 'Students can link to this course only if their email ends in one of these domains. Separate several with commas. You can change this later.'),
    el('button', { type: 'submit' }, 'Create course'),
    message,
  );
}

function courseCard(course) {
  const body = el('div', {}, el('p', {}, 'Loading roster…'));
  const card = el('div', { class: 'card' },
    el('h2', {}, `${course.name}`),
    el('p', { class: 'muted' }, `${course.campus} · ${course.term}`),
    domainsForm(course),
    importSection(course, () => loadRoster(course, body)),
    el('h2', { style: 'margin-top:24px' }, 'Roster'),
    body,
  );
  loadRoster(course, body);
  return card;
}

function domainsForm(course) {
  const message = el('div');
  const input = el('input', { type: 'text', id: 'edit-domains', value: course.email_domains.join(', '), placeholder: 'e.g. ucmerced.edu' });
  return el('form', {
    async onSubmit(event) {
      event.preventDefault();
      const email_domains = parseDomains(input.value);
      const { error } = await supabase.from('courses').update({ email_domains }).eq('id', course.id);
      if (error) { showMessage(message, error.message, 'error'); return; }
      course.email_domains = email_domains;
      input.value = email_domains.join(', ');
      showMessage(message, email_domains.length
        ? `Saved. Students with ${email_domains.map((d) => '@' + d).join(' or ')} emails can link.`
        : 'Saved. No domains are allowed, so no students can link yet.', 'ok');
    },
  },
    el('label', { for: 'edit-domains' }, 'Student email domains'),
    el('div', { class: 'toolbar' },
      el('div', { style: 'flex:1;min-width:200px' }, input),
      el('button', { type: 'submit' }, 'Save')),
    course.email_domains.length === 0
      ? el('p', { class: 'message error' }, 'No email domains set, so no students can link to this roster yet.')
      : null,
    message,
  );
}

function importSection(course, onImported) {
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
    const { students, skipped, hasSisLogin, hasSisUser } = parsed;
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
      preview.replaceChildren();
      fileInput.value = '';
      showMessage(message, `Imported ${students.length} students. Students already on the roster were updated; nobody was removed.`, 'ok');
      onImported();
    });
    setChildren(preview,
      el('p', {}, `Found ${students.length} students in `, el('strong', {}, file.name), '.'),
      skipped.length ? el('p', { class: 'small' }, `Skipped: ${skipped.join('; ')}`) : null,
      !hasSisLogin ? el('p', { class: 'message error' }, 'This file has no "SIS Login ID" column, so students can\'t be matched by email automatically. They\'ll need to type their student ID.') : null,
      !hasSisUser ? el('p', { class: 'message error' }, 'This file has no "SIS User ID" column, so students can\'t link by typing their student ID.') : null,
      button,
    );
  });

  return el('div', { style: 'margin-top:20px' },
    el('label', { for: 'roster-file' }, 'Import roster from Canvas'),
    el('p', { class: 'small', style: 'margin-top:0' }, 'In Canvas: Grades > Export > Export Entire Gradebook, then choose the downloaded .csv file here. Importing again later adds new students and updates existing ones.'),
    fileInput,
    preview,
    message,
  );
}

async function loadRoster(course, body) {
  const { data, error } = await supabase
    .from('roster')
    .select('id, name, section, sis_user_id, sis_login_id, auth_user_id, linked_at')
    .eq('course_id', course.id)
    .order('name');
  if (error) { showMessage(body, error.message, 'error'); return; }
  if (data.length === 0) {
    body.replaceChildren(el('p', { class: 'muted' }, 'No students yet. Import a Canvas gradebook export above.'));
    return;
  }

  const linked = data.filter((r) => r.auth_user_id).length;
  body.replaceChildren(
    el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('strong', {}, data.length), 'students'),
      el('div', { class: 'stat' }, el('strong', {}, linked), 'signed in'),
      el('div', { class: 'stat' }, el('strong', {}, data.length - linked), 'not yet')),
    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {},
        el('th', {}, 'Name'), el('th', {}, 'Section'), el('th', {}, 'SIS Login ID'),
        el('th', {}, 'Student ID'), el('th', {}, 'Signed in'), el('th', {}, ''))),
      el('tbody', {}, data.map((r) => el('tr', {},
        el('td', {}, r.name),
        el('td', {}, r.section ?? ''),
        el('td', {}, r.sis_login_id ?? ''),
        el('td', {}, r.sis_user_id ?? ''),
        r.auth_user_id
          ? el('td', { class: 'linked' }, '✓ ', new Date(r.linked_at).toLocaleDateString())
          : el('td', { class: 'muted' }, '—'),
        el('td', {}, r.auth_user_id
          ? el('button', {
              type: 'button', class: 'secondary small-button',
              async onClick() {
                if (!confirm(`Unlink ${r.name}? They'll need to sign in and link again.`)) return;
                const { error: unlinkError } = await supabase.from('roster')
                  .update({ auth_user_id: null, linked_at: null }).eq('id', r.id);
                if (unlinkError) { alert(unlinkError.message); return; }
                loadRoster(course, body);
              },
            }, 'Unlink')
          : null),
      ))),
    )),
  );
}

start().catch((err) => showMessage(app, err.message, 'error'));
