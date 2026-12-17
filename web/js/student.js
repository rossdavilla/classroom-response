// Student app: sign in, link to a class roster, then two tabs:
//   Classroom  the question being presented now, and earlier ones today
//   Gradebook  every question asked so far, with your answers
import { supabase, el, setChildren, showMessage, renderLogin, signOut, brand, illustration } from './common.js';
import { classroomView } from './student-classroom.js';
import { gradebookView } from './student-gradebook.js';
import { icon } from './questions.js';
import { setupCheckView, setupReminder, latestPass } from './setup-check.js';

const app = document.getElementById('app');
const SAFETY_REFRESH_MS = 20000; // in case a live update is missed (phone asleep, weak Wi-Fi)

async function start() {
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    showHome(session);
  } else {
    renderLogin(app, {
      heading: 'Sign in',
      intro: 'Use your school email. We\'ll email you a code; no password needed. You only do this once per phone.',
      art: 'signin-welcome',
      onSignedIn: showHome,
    });
  }
}

async function showHome(session, studentId = null) {
  const message = el('div', { class: 'message-slot' });
  app.replaceChildren(el('div', { class: 'card' }, el('p', {}, 'Finding your classes…')));

  const { data: links, error } = await supabase.rpc(
    'link_my_roster',
    studentId ? { p_student_id: studentId } : {},
  );

  if (error) {
    const card = el('div', { class: 'card' }, el('h1', {}, 'Something went wrong'), message, signedInBar(session));
    app.replaceChildren(card);
    showMessage(message, error.message, 'error');
    if (studentId) card.append(el('button', { type: 'button', onClick: () => showHome(session) }, 'Back'));
    return;
  }

  if (links.length > 0) {
    startApp(session, links);
    return;
  }

  // Not matched automatically: ask for the student ID once.
  const input = el('input', {
    type: 'text', id: 'student-id', required: true, inputmode: 'numeric',
    autocomplete: 'off', placeholder: 'e.g. 100123456',
  });
  const button = el('button', { type: 'submit' }, 'Find my class');
  app.replaceChildren(el('form', {
    class: 'card',
    onSubmit(event) {
      event.preventDefault();
      button.disabled = true;
      showHome(session, input.value.trim());
    },
  },
    el('div', { class: 'login-brand' }, brand()),
    illustration('find-class', 'login-art'),
    el('h1', {}, 'Let\'s find your class'),
    studentId
      ? el('p', { class: 'message error', role: 'alert' },
          'That student ID didn\'t match a class roster for your email. Check the number and try again.')
      : el('p', {}, 'We couldn\'t match your email to a class roster automatically.'),
    el('p', {}, 'Enter your student ID number. You only need to do this once.'),
    el('label', { for: 'student-id' }, 'Student ID'),
    input,
    button,
    message,
    el('p', { class: 'small' },
      'Still stuck? Make sure you signed in with your school email (not a personal one), or ask your instructor.'),
    signedInBar(session),
  ));
  input.focus();
}

function signedInBar(session) {
  return el('p', { class: 'small signed-in' },
    'Signed in as ', el('strong', {}, session.user.email), ' · ',
    el('button', { type: 'button', class: 'link', onClick: signOut }, 'Sign out'));
}

async function startApp(session, links) {
  document.body.classList.add('student');
  app.className = '';

  // Course details (campus, term) and this student's roster row in each course.
  const ids = links.map((l) => l.course_id);
  const [{ data: courseRows }, { data: rosterRows }] = await Promise.all([
    supabase.from('courses').select('id, name, campus, term').in('id', ids),
    supabase.from('roster').select('id, course_id, section').in('course_id', ids),
  ]);
  const courses = links.map((l) => {
    const c = courseRows?.find((r) => r.id === l.course_id) ?? {};
    const r = rosterRows?.find((x) => x.course_id === l.course_id) ?? {};
    return { id: l.course_id, name: l.course_name, campus: c.campus, term: c.term, section: r.section ?? l.section, rosterId: r.id };
  }).filter((c) => c.rosterId);

  const saved = localStorage.getItem('monocle.course');
  let course = courses.find((c) => c.id === saved) ?? courses[0];
  let tab = 'classroom';
  let view = null;
  let showAccount = false;
  let classroomDot = false;
  // Setup check: shown in place of the tabs while open (#setup opens it,
  // e.g. from poll.ravilla.org/setup). The Classroom tab reminds until a pass.
  let setupOpen = location.hash === '#setup';
  let setupPass = await latestPass();
  const openSetup = () => {
    setupOpen = true;
    showAccount = false;
    history.replaceState(null, '', '#setup');
    mount();
    window.scrollTo(0, 0);
  };

  const top = el('div', { class: 'app-top' });
  const body = el('div', { class: 'app-body' });
  const tabbar = el('nav', { class: 'tabbar', 'aria-label': 'Sections' });
  app.replaceChildren(top, body, tabbar);

  function tabButton(key, label, iconName, dot = false) {
    return el('button', {
      type: 'button', class: tab === key && !setupOpen ? 'active' : '', 'aria-current': tab === key && !setupOpen ? 'page' : null,
      onClick: () => {
        if (tab === key && !setupOpen) return;
        if (setupOpen) { setupOpen = false; history.replaceState(null, '', location.pathname); }
        tab = key;
        mount();
      },
    },
      el('span', { class: 'tab-icon', style: 'position:relative' }, icon(iconName),
        dot ? el('span', { 'aria-label': 'new question', style: 'position:absolute;top:2px;right:12px;width:9px;height:9px;border-radius:50%;background:var(--persimmon)' }) : null),
      label);
  }

  function renderChrome() {
    setChildren(top,
      brand(),
      el('button', { type: 'button', class: 'account-button', 'aria-expanded': String(showAccount),
        onClick: () => { showAccount = !showAccount; mount(); } }, 'Account'));
    setChildren(tabbar,
      tabButton('classroom', 'Classroom', 'classroom', classroomDot && tab !== 'classroom'),
      tabButton('gradebook', 'Gradebook', 'gradebook'));
  }

  function header() {
    return el('div', {},
      showAccount ? el('div', { class: 'card', style: 'margin-top:8px' },
        el('p', { style: 'margin:0 0 4px' }, 'Signed in as ', el('strong', {}, session.user.email)),
        el('p', { class: 'small', style: 'margin:4px 0 0' },
          setupPass ? `Setup check passed ${new Date(setupPass.checked_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ` : 'Setup check not done yet · ',
          el('button', { type: 'button', class: 'link', onClick: openSetup }, setupPass ? 'Test again' : 'Check my setup')),
        el('button', { type: 'button', class: 'secondary', onClick: signOut }, 'Sign out')) : null,
      el('h1', { class: 'page-title' }, tab === 'classroom' ? 'Classroom' : 'Gradebook'),
      el('p', { class: 'course-line' }, course.name),
      el('p', { class: 'course-sub' }, [course.campus, course.term, course.section].filter(Boolean).join(' · ')),
      courses.length > 1
        ? el('div', { class: 'course-chips', 'aria-label': 'Your classes' },
            courses.map((c) => el('button', {
              type: 'button', class: c.id === course.id ? 'active' : '', 'aria-pressed': String(c.id === course.id),
              onClick: () => { course = c; localStorage.setItem('monocle.course', c.id); mount(); },
            }, c.name)))
        : null,
    );
  }

  function mount() {
    view?.stop?.();
    if (setupOpen) {
      renderChrome();
      const content = el('div');
      setChildren(body, content);
      view = setupCheckView({
        container: content,
        onDone(pass) {
          if (pass) setupPass = pass;
          setupOpen = false;
          tab = 'classroom';
          history.replaceState(null, '', location.pathname);
          mount();
          window.scrollTo(0, 0);
        },
      });
      return;
    }
    if (tab === 'classroom') classroomDot = false;
    renderChrome();
    const content = el('div');
    setChildren(body, header(), tab === 'classroom' && !setupPass ? setupReminder(openSetup) : null, content);
    view = tab === 'classroom'
      ? classroomView({ course, container: content })
      : gradebookView({ course, container: content });
  }

  async function checkForOpen() {
    if (tab === 'classroom') return;
    const { data } = await supabase.from('questions')
      .select('id, class_sessions!inner(course_id)')
      .eq('is_open', true).eq('class_sessions.course_id', course.id).limit(1);
    const { data: att } = await supabase.from('class_sessions').select('id')
      .eq('course_id', course.id).not('attendance_opens_at', 'is', null).is('attendance_closes_at', null).limit(1);
    const dot = (data?.length ?? 0) > 0 || (att?.length ?? 0) > 0;
    if (dot !== classroomDot) { classroomDot = dot; renderChrome(); }
  }

  // Live updates: any change to a question this student can see refreshes
  // the open tab. A small random delay spreads out a full lecture's requests.
  let timer = null;
  const refreshSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { view?.refresh?.(); checkForOpen(); }, 150 + Math.random() * 1200);
  };
  supabase.channel('student-questions')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'questions' }, refreshSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'class_sessions' }, refreshSoon)
    .subscribe((status) => { if (status === 'SUBSCRIBED') refreshSoon(); });
  setInterval(() => { if (document.visibilityState === 'visible') { view?.refresh?.(); checkForOpen(); } }, SAFETY_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshSoon(); });

  window.addEventListener('hashchange', () => { if (location.hash === '#setup' && !setupOpen) openSetup(); });

  mount();
}

start();
