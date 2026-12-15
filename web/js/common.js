import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

// Sessions are kept in the browser's storage, so a student stays signed in
// on their phone for the whole term unless they sign out.
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

// Build DOM elements without innerHTML, so names from a roster file can never
// be interpreted as HTML.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'class') {
      node.className = value;
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// Like node.replaceChildren(), but skips null/false (which replaceChildren
// would show as the text "null").
export function setChildren(node, ...children) {
  node.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

// Monocle logo + wordmark.
export function brand(suffix = '') {
  return el('span', { class: 'brand' },
    el('img', { src: '/img/monocle.svg', alt: '', width: '30', height: '30' }),
    'Monocle', suffix ? el('span', { class: 'muted', style: 'font-weight:600' }, ` ${suffix}`) : null);
}

// A spot illustration from web/img (see docs/style-guide.md). Hidden if the
// file is missing, so a page never shows a broken image.
export function illustration(name, className = '') {
  return el('img', {
    src: `/img/${name}.png`, alt: '', class: className, width: '220', height: '220', loading: 'lazy',
    onError: (e) => { e.target.style.display = 'none'; },
  });
}

export function showMessage(container, text, kind = 'info') {
  container.replaceChildren(el('p', { class: `message ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text));
}

// Turn Supabase Auth errors into plain language.
export function friendlyAuthError(error) {
  const msg = (error && error.message) || String(error);
  if (/rate limit|too many|security purposes/i.test(msg)) {
    return 'Please wait a minute before asking for another code.';
  }
  if (/expired|invalid|token/i.test(msg)) {
    return 'That code didn\'t work. Check it and try again, or ask for a new code.';
  }
  if (/fetch|network/i.test(msg)) {
    return 'Couldn\'t reach the server. Check your internet connection and try again.';
  }
  return msg;
}

// Sign-in with a one-time code sent by email. Calls onSignedIn(session) when done.
export function renderLogin(container, { heading, intro, onSignedIn, art = null }) {
  const message = el('div', { class: 'message-slot' });

  function emailStep(prefill = '') {
    const input = el('input', {
      type: 'email', id: 'email', name: 'email', required: true, autocomplete: 'email',
      inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', value: prefill,
      placeholder: 'you@school.edu',
    });
    const button = el('button', { type: 'submit' }, 'Send me a code');
    const form = el('form', {
      class: 'card',
      async onSubmit(event) {
        event.preventDefault();
        const email = input.value.trim().toLowerCase();
        button.disabled = true;
        button.textContent = 'Sending…';
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: true },
        });
        if (error) {
          button.disabled = false;
          button.textContent = 'Send me a code';
          showMessage(message, friendlyAuthError(error), 'error');
          return;
        }
        codeStep(email);
      },
    },
      el('div', { class: 'login-brand' }, brand()),
      art ? illustration(art, 'login-art') : null,
      el('h1', {}, heading),
      intro ? el('p', {}, intro) : null,
      el('label', { for: 'email' }, 'Your school email address'),
      input,
      button,
      message,
    );
    container.replaceChildren(form);
    message.replaceChildren();
    input.focus();
  }

  function codeStep(email) {
    const input = el('input', {
      type: 'text', id: 'code', name: 'code', required: true, autocomplete: 'one-time-code',
      inputmode: 'numeric', pattern: '[0-9]{6,10}', maxlength: '10', placeholder: '123456',
      class: 'code-input',
    });
    const button = el('button', { type: 'submit' }, 'Sign in');
    const resend = el('button', { type: 'button', class: 'link', disabled: true }, 'Send a new code');
    let wait = 60;
    const timer = setInterval(() => {
      wait -= 1;
      resend.textContent = wait > 0 ? `Send a new code (in ${wait}s)` : 'Send a new code';
      if (wait <= 0) { resend.disabled = false; clearInterval(timer); }
    }, 1000);
    resend.textContent = `Send a new code (in ${wait}s)`;
    resend.addEventListener('click', async () => {
      resend.disabled = true;
      const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      showMessage(message, error ? friendlyAuthError(error) : 'A new code is on its way.', error ? 'error' : 'info');
    });

    const form = el('form', {
      class: 'card',
      async onSubmit(event) {
        event.preventDefault();
        const token = input.value.replace(/\s/g, '');
        button.disabled = true;
        button.textContent = 'Checking…';
        const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
        if (error) {
          button.disabled = false;
          button.textContent = 'Sign in';
          showMessage(message, friendlyAuthError(error), 'error');
          return;
        }
        clearInterval(timer);
        onSignedIn(data.session);
      },
    },
      el('div', { class: 'login-brand' }, brand()),
      el('h1', {}, 'Check your email'),
      el('p', {}, 'We sent a code to ', el('strong', {}, email),
        '. It can take a minute to arrive. If you don\'t see it, check your spam or junk folder.'),
      el('label', { for: 'code' }, 'Code from the email'),
      input,
      button,
      message,
      el('p', { class: 'small' },
        resend, ' · ',
        el('button', { type: 'button', class: 'link', onClick: () => { clearInterval(timer); emailStep(email); } },
          'Use a different email')),
    );
    container.replaceChildren(form);
    message.replaceChildren();
    input.focus();
  }

  emailStep();
}

export async function signOut() {
  await supabase.auth.signOut();
  location.reload();
}
