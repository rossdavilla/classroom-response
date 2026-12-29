// Instructor dashboard: sign-in, then a course picker and four tabs, like
// Top Hat's course page (the look is Monocle's own):
//   Content    class days and their questions; present, results, points
//   Gradebook  every student's points for every question
//   Students   roster, Canvas import, who can join
//   Exams      exam camera: open and close it, look through the photos
import { supabase, el, setChildren, showMessage, renderLogin, signOut, brand } from './common.js';
import { contentView } from './instructor-content.js';
import { gradebookView } from './instructor-gradebook.js';
import { studentsView, newCourseForm } from './instructor-students.js';
import { examsView } from './instructor-exams.js';

const app = document.getElementById('app');
const TABS = [
  ['content', 'Content'],
  ['gradebook', 'Gradebook'],
  ['students', 'Students'],
  ['exams', 'Exams'],
];
const COURSE_KEY = 'monocle.instructor.course';

let session = null;
let courses = [];
let selectedId = localStorage.getItem(COURSE_KEY);
let tab = TABS.some(([k]) => `#${k}` === location.hash) ? location.hash.slice(1) : 'content';
let creating = false;
let view = null; // the tab on screen: { stop() }

async function start() {
  const { data } = await supabase.auth.getSession();
  if (data.session) {
    await signedIn(data.session);
  } else {
    app.className = 'narrow';
    renderLogin(app, {
      heading: 'Instructor sign-in',
      intro: 'We\'ll email you a code; no password needed.',
      onSignedIn: signedIn,
    });
  }
}

async function signedIn(newSession) {
  session = newSession;
  const { data: me, error } = await supabase.from('instructors').select('name').maybeSingle();
  if (error || !me) {
    app.className = 'narrow';
    app.replaceChildren(el('div', { class: 'card' },
      el('h1', {}, 'Not set up as an instructor'),
      el('p', {}, 'You\'re signed in, but this account isn\'t on the instructor list yet.'),
      el('p', { class: 'small' }, 'Email: ', session.user.email),
      el('p', { class: 'small' }, 'User ID: ', session.user.id),
      el('button', { type: 'button', class: 'secondary', onClick: signOut }, 'Sign out'),
    ));
    return;
  }
  document.body.classList.add('instructor');
  app.className = 'dash';
  await loadCourses();
  render();
}

async function loadCourses() {
  const { data, error } = await supabase
    .from('courses')
    .select('id, name, campus, term, email_domains, geofence_radius_m, created_at')
    .order('created_at');
  if (error) throw error;
  courses = data;
  if (!courses.some((c) => c.id === selectedId)) selectedId = courses.at(-1)?.id ?? null;
  if (selectedId) localStorage.setItem(COURSE_KEY, selectedId);
}

function render() {
  view?.stop?.();
  view = null;
  const course = courses.find((c) => c.id === selectedId) ?? null;
  const showCourse = course && !creating;

  const picker = el('select', {
    class: 'course-picker', 'aria-label': 'Course',
    onChange(e) {
      if (e.target.value === '__new') { creating = true; render(); return; }
      creating = false;
      selectedId = e.target.value;
      localStorage.setItem(COURSE_KEY, selectedId);
      render();
    },
  },
  courses.map((c) => el('option', { value: c.id, selected: showCourse && c.id === selectedId }, `${c.name} (${c.term})`)),
  el('option', { value: '__new', selected: !showCourse }, '+ New course…'));

  const menu = el('div', { class: 'account-menu', hidden: true },
    el('p', { class: 'muted' }, session.user.email),
    el('button', { type: 'button', class: 'secondary small-button', onClick: signOut }, 'Sign out'));
  const account = el('button', {
    type: 'button', class: 'account-button', 'aria-expanded': 'false',
    onClick(e) {
      menu.hidden = !menu.hidden;
      e.currentTarget.setAttribute('aria-expanded', String(!menu.hidden));
    },
  }, 'Account ▾');

  const main = el('div', { class: 'i-main' });
  setChildren(app,
    el('header', { class: 'i-header' },
      el('div', { class: 'i-header-row' },
        brand(),
        el('div', { class: 'crumbs' }, el('span', { class: 'muted' }, 'Courses /'), picker),
        showCourse ? el('span', { class: 'join muted' }, 'Students join at ', el('strong', {}, 'poll.ravilla.org')) : null,
        el('div', { class: 'account' }, account, menu)),
      showCourse
        ? el('nav', { class: 'i-tabs', 'aria-label': 'Course pages' }, TABS.map(([key, label]) => el('button', {
            type: 'button', class: key === tab ? 'active' : '', 'aria-current': key === tab ? 'page' : null,
            onClick() { tab = key; history.pushState(null, '', `#${key}`); render(); },
          }, label)))
        : null),
    main,
  );

  if (!showCourse) {
    setChildren(main, el('div', { class: 'card narrow-card' },
      el('h2', {}, courses.length ? 'New course' : 'Create your first course'),
      newCourseForm(async (id) => {
        creating = false;
        selectedId = id;
        tab = 'students';
        history.replaceState(null, '', '#students');
        await loadCourses();
        render();
      }),
      courses.length ? el('button', { type: 'button', class: 'quiet', onClick: () => { creating = false; render(); } }, 'Cancel') : null));
    return;
  }

  if (tab === 'content') view = contentView({ course, container: main });
  else if (tab === 'gradebook') view = gradebookView({ course, container: main });
  else if (tab === 'exams') view = examsView({ course, container: main });
  else view = studentsView({ course, container: main, onCourseChanged: async () => { await loadCourses(); render(); } });
}

// Back/forward or a typed #content / #gradebook / #students switches tabs.
window.addEventListener('hashchange', () => {
  const wanted = location.hash.slice(1);
  if (session && TABS.some(([key]) => key === wanted) && wanted !== tab) { tab = wanted; render(); }
});

// Close the account menu when clicking elsewhere.
document.addEventListener('click', (e) => {
  const menu = document.querySelector('.account-menu');
  if (menu && !menu.hidden && !e.target.closest('.account')) {
    menu.hidden = true;
    document.querySelector('.account-button')?.setAttribute('aria-expanded', 'false');
  }
});

start().catch((err) => showMessage(app, err.message, 'error'));
