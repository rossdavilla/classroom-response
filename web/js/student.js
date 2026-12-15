import { supabase, el, showMessage, renderLogin, signOut } from './common.js';
import { startLivePolls } from './student-polls.js';

const app = document.getElementById('app');

async function start() {
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    showHome(session);
  } else {
    renderLogin(app, {
      heading: 'Sign in to Monocle',
      intro: 'Use your school email. We\'ll email you a code; no password needed. You only do this once per phone.',
      onSignedIn: showHome,
    });
  }
}

function signedInBar(session) {
  return el('p', { class: 'small signed-in' },
    'Signed in as ', el('strong', {}, session.user.email), ' · ',
    el('button', { type: 'button', class: 'link', onClick: signOut }, 'Sign out'));
}

async function showHome(session, studentId = null) {
  const message = el('div', { class: 'message-slot' });
  app.replaceChildren(el('div', { class: 'card' }, el('p', {}, 'Finding your classes…')));

  const { data: courses, error } = await supabase.rpc(
    'link_my_roster',
    studentId ? { p_student_id: studentId } : {},
  );

  if (error) {
    const card = el('div', { class: 'card' }, el('h1', {}, 'Something went wrong'), message, signedInBar(session));
    app.replaceChildren(card);
    showMessage(message, error.message, 'error');
    if (studentId) {
      // e.g. too many tries: still let them see the form again later
      card.append(el('button', { type: 'button', onClick: () => showHome(session) }, 'Back'));
    }
    return;
  }

  if (courses.length > 0) {
    const live = el('div', {}, el('div', { class: 'card' }, el('p', { class: 'muted' }, 'Checking for a question…')));
    app.replaceChildren(
      live,
      el('div', { class: 'card' },
        el('p', { style: 'margin-bottom:4px' }, 'Your classes:'),
        el('ul', { class: 'course-list' },
          courses.map((c) => el('li', {},
            el('strong', {}, c.course_name),
            c.section ? el('span', { class: 'muted' }, ` · ${c.section}`) : null))),
        signedInBar(session)),
    );
    startLivePolls(courses, live);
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

start();
