// Location for attendance: read the best location a phone can give in a few
// seconds, tell which phone and browser this is, and explain how to fix a
// location problem in plain steps (a web page can't open Settings for them).

export const IMPRECISE_M = 1000; // readings less precise than this can't verify (Precise Location off)

// Which device and browser, and whether this is an app's built-in browser
// (Instagram, Snapchat, the Canvas app...), which often blocks location.
export function detectDevice(ua = navigator.userAgent) {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const apps = [
    [/Instagram/, 'Instagram'], [/FBAN|FBAV|FB_IAB/, 'Facebook'], [/Snapchat/, 'Snapchat'],
    [/musical_ly|TikTok|BytedanceWebview/, 'TikTok'], [/LinkedInApp/, 'LinkedIn'], [/Twitter/, 'X'],
    [/CanvasStudent|Canvas\//, 'Canvas'], [/GroupMe/, 'GroupMe'], [/Discord/, 'Discord'],
  ];
  const inApp = apps.find(([re]) => re.test(ua))?.[1] ?? null;
  let browser = 'Other browser';
  if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet';
  else if (/EdgiOS|EdgA|Edg\//.test(ua)) browser = 'Edge';
  else if (/FxiOS|Firefox/.test(ua)) browser = 'Firefox';
  else if (/CriOS|Chrome/.test(ua)) browser = 'Chrome';
  else if (/Safari/.test(ua)) browser = 'Safari';
  return {
    device: ios ? 'iPhone' : android ? 'Android' : 'Computer',
    browser: inApp ? `${inApp} app` : browser,
    inApp,
  };
}

// Watches the location for up to maxMs and keeps the most accurate reading
// (the first reading indoors is often the worst). Stops early on a very good
// reading (goodEnoughM), or after settleMs on one that's good enough for a
// wide check-in area (settleM). Resolves to { lat, lng, accuracy } or
// { errorCode } (1 denied, 2 unavailable, 3 timed out).
export function readLocation({ maxMs = 10000, goodEnoughM = 25, settleMs = 4000, settleM = 100 } = {}) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve({ errorCode: 2 }); return; }
    let best = null;
    let lastError = null;
    let done = false;
    let watchId = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(settleTimer);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      resolve(result);
    };
    const timer = setTimeout(() => finish(best ?? { errorCode: lastError ?? 3 }), maxMs);
    let settled = false;
    const settleTimer = setTimeout(() => {
      settled = true;
      if (best && best.accuracy <= settleM) finish(best);
    }, settleMs);
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const reading = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
        if (!best || reading.accuracy < best.accuracy) best = reading;
        if (best.accuracy <= goodEnoughM || (settled && best.accuracy <= settleM)) finish(best);
      },
      (err) => {
        lastError = err.code;
        if (err.code === 1) finish({ errorCode: 1 }); // denied: waiting won't help
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxMs },
    );
  });
}

// What went wrong, and the steps to fix it on this phone.
// problem: 'in_app' | 'denied' | 'unavailable' | 'timeout' | 'imprecise' | 'outside'
export function problemFor({ errorCode = null, accuracy = null, status = null }, info = detectDevice()) {
  if (info.inApp) return 'in_app';
  if (errorCode === 1) return 'denied';
  if (errorCode === 2) return 'unavailable';
  if (errorCode === 3 || (status === 'failed' && errorCode === null)) return 'timeout';
  if (accuracy !== null && accuracy > IMPRECISE_M) return 'imprecise';
  if (status === 'unverified') return 'outside';
  return null;
}

// again: what to do after opening the page in a real browser.
export function fixSteps(problem, info = detectDevice(), { again = 'Go to poll.ravilla.org there and check in again.' } = {}) {
  const { device, browser, inApp } = info;
  const iosApp = browser.startsWith('Chrome') ? 'Chrome' : browser.startsWith('Firefox') ? 'Firefox' : browser.startsWith('Edge') ? 'Edge' : 'Safari Websites';
  const iphoneSystem = [
    'Open the Settings app, then Privacy & Security, then Location Services.',
    'Turn Location Services on.',
    `Scroll down, tap ${iosApp}, and choose "While Using the App".`,
    'Turn on Precise Location.',
    'Come back here and tap Try again.',
  ];
  const androidSystem = [
    'Swipe down from the top of the screen and turn on Location.',
    `Open the Settings app, then Apps, then ${browser === 'Samsung Internet' ? 'Samsung Internet' : 'Chrome'}, then Permissions, then Location, and choose "Allow only while using the app". Turn on "Use precise location".`,
    'Come back here and tap Try again.',
  ];
  switch (problem) {
    case 'in_app':
      return {
        title: `Open this page in ${device === 'Android' ? 'Chrome' : 'Safari'}`,
        text: `The ${inApp} app's built-in browser often blocks location.`,
        steps: [
          'Tap the menu button (… or ⋮) at the top or bottom of the screen.',
          `Choose "Open in ${device === 'Android' ? 'Chrome' : 'Safari'}" (or "Open in browser").`,
          again,
        ],
      };
    case 'denied':
      if (device === 'iPhone' && iosApp === 'Safari Websites') {
        return {
          title: 'Let Safari use your location',
          text: 'Your phone said no to sharing your location with this page.',
          steps: [
            'Tap the page-settings button (aA or ☰) at the left of the address bar.',
            'Tap Website Settings, then set Location to Allow.',
            'Still not working? Open the Settings app, then Privacy & Security, then Location Services. Turn it on, tap Safari Websites, choose "While Using the App", and turn on Precise Location.',
            'Come back here and tap Try again.',
          ],
        };
      }
      if (device === 'iPhone') return { title: `Let ${iosApp} use your location`, text: 'Your phone said no to sharing your location with this page.', steps: iphoneSystem };
      if (device === 'Android') {
        return {
          title: 'Let this page use your location',
          text: 'Your phone said no to sharing your location with this page.',
          steps: [
            'Tap the icon at the left of the address bar, then Permissions (or Site settings), then Location, and choose Allow.',
            ...androidSystem,
          ],
        };
      }
      return {
        title: 'Let this page use your location',
        text: 'Your browser said no to sharing your location with this page.',
        steps: ['Click the icon at the left of the address bar.', 'Set Location to Allow.', 'Reload the page and try again.'],
      };
    case 'unavailable':
      return {
        title: 'Turn on location',
        text: 'Your phone couldn\'t find its location. Location may be turned off.',
        steps: device === 'iPhone' ? iphoneSystem : device === 'Android' ? androidSystem
          : ['Turn on Location Services for your browser in your computer\'s settings.', 'Then try again.'],
      };
    case 'timeout':
      return {
        title: 'Your phone took too long to find you',
        text: 'This happens indoors sometimes.',
        steps: [
          'Turn on Wi-Fi. It helps your phone find its location, even if you don\'t join a network.',
          'Then tap Try again.',
        ],
      };
    case 'imprecise':
      return {
        title: 'Turn on Precise Location',
        text: 'Your phone only gave an approximate location (off by more than a kilometer).',
        steps: device === 'iPhone'
          ? ['Open the Settings app, then Privacy & Security, then Location Services.', `Tap ${iosApp}.`, 'Turn on Precise Location.', 'Come back here and tap Try again.']
          : device === 'Android'
            ? [`Open the Settings app, then Apps, then ${browser === 'Samsung Internet' ? 'Samsung Internet' : 'Chrome'}, then Permissions, then Location.`, 'Turn on "Use precise location".', 'Come back here and tap Try again.']
            : ['Turn on Wi-Fi, then try again.'],
      };
    case 'outside':
      return {
        title: 'Your phone placed you outside the classroom',
        text: 'Phones are often off by a lot indoors.',
        steps: ['Turn on Wi-Fi. It helps your phone find its location, even if you don\'t join a network.', 'Then tap Try again.'],
      };
    default:
      return null;
  }
}

// "120 m", "1.4 km"
export const formatDistance = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
