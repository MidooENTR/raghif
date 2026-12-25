// The phone side for iPhone and any browser: the same bridge the Android app has, written with what Safari offers.
// Left out on purpose: reminders and widgets. A web app cannot do either by itself, and the settings hide what the bridge does not have.
(() => {
  if (window.Raghif || window.claude) return;
  const C = self.RAGHIF_WEB, mem = {}, get = k => { try { return localStorage.getItem(k) ?? mem[k] ?? ''; } catch { return mem[k] ?? ''; } }, set = (k, v) => { mem[k] = v; try { localStorage.setItem(k, v); } catch { /* kept until the app closes */ } };
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1), inside = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const tell = (...a) => window.__native?.(...a), b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };

  /* ---------- voice: recorded by the browser, sent as WAV, because every browser records its own format ---------- */
  let turn = 0, rec = null, stream = null, chunks = [];
  const drop = () => { turn++; try { if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); } } catch { /* already stopped */ } stream?.getTracks().forEach(t => t.stop()); rec = stream = null; chunks = []; };
  async function wav(blob) {
    const raw = await blob.arrayBuffer(); let a;
    try { a = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(raw.slice(0)); } catch { a = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(raw.slice(0)); }
    const n = a.length, out = new DataView(new ArrayBuffer(44 + n * 2)), ch = [...Array(a.numberOfChannels)].map((_, i) => a.getChannelData(i)), w = (at, s) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, a.sampleRate, true); out.setUint32(28, a.sampleRate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { let v = 0; for (const c of ch) v += c[i]; v = Math.max(-1, Math.min(1, v / ch.length)); out.setInt16(44 + i * 2, v * 32767, true); }
    return out.buffer;
  }

  /* ---------- the diary's second copy: Safari writes localStorage to the disk a moment later, this one at once ---------- */
  let db = null, waiting = '', writing = false;
  const opened = () => db ||= new Promise((ok, no) => { const r = indexedDB.open('raghif', 1); r.onupgradeneeded = () => r.result.createObjectStore('diary'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function flush() {
    if (writing) return; writing = true;
    try { while (waiting) { const t = waiting, d = await opened(); waiting = ''; await new Promise((ok, no) => { const x = d.transaction('diary', 'readwrite', { durability: 'strict' }); x.objectStore('diary').put(t, 'now'); x.oncomplete = ok; x.onabort = () => no(x.error); }); } } catch { db = null; } // localStorage still has it
    writing = false;
  }
  const kept = async () => { const d = await opened(); return new Promise((ok, no) => { const r = d.transaction('diary').objectStore('diary').get('now'); r.onsuccess = () => ok(r.result || ''); r.onerror = () => no(r.error); }); };

  /* ---------- a message to everyone, from the same small file the Android app reads ---------- */
  const news = () => { try { return JSON.parse(get('raghif.news') || '{}'); } catch { return {}; } };

  window.Raghif = {
    web: true, audioType: 'audio/wav',
    hasKey: () => !!get('raghif.key'), setKey: k => set('raghif.key', String(k).trim()),
    takeAct: () => '', sharedText: () => '', inbox: () => '[]', inboxDone() {},
    locale: () => navigator.language || 'en',
    diarySave: t => { waiting = t; flush(); }, diaryRead: () => Promise.race([kept(), new Promise(ok => setTimeout(ok, 1500, ''))]),
    openUrl: u => { if (/^https:/.test(u)) window.open(u, '_blank', 'noopener'); },
    async startRec() {
      drop(); const mine = turn;
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true }); if (mine !== turn) return s.getTracks().forEach(t => t.stop());
        stream = s; rec = new MediaRecorder(s); rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        rec.start(); tell('rec', 'on');
      } catch (e) { if (mine === turn) { drop(); tell('rec', e?.name === 'NotAllowedError' ? 'denied' : 'error'); } }
    },
    stopRec() {
      if (!rec) return tell('rec', 'error'); const mine = turn, r = rec;
      r.onstop = async () => {
        const blob = new Blob(chunks, { type: r.mimeType }); stream?.getTracks().forEach(t => t.stop());
        try { const w = b64(await wav(blob)); if (mine === turn) { drop(); tell('rec', 'audio', w); } } catch { if (mine === turn) { drop(); tell('rec', 'error'); } }
      };
      try { r.stop(); } catch { drop(); tell('rec', 'error'); }
    },
    cancelRec: drop,
    async save(name, text) {
      const f = new File([text], name, { type: 'application/json' });
      if (ios && navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); tell('saved', true); } catch (e) { tell('saved', false); } return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); tell('saved', true);
    },
    async post(id, model, body) {
      const stop = new AbortController(), t = setTimeout(() => stop.abort(), 120000);
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': get('raghif.key') }, body, signal: stop.signal, referrerPolicy: 'no-referrer', cache: 'no-store' });
        tell('http', id, r.status, await r.text());
      } catch (e) { tell('http', id, e instanceof TypeError && /header|ByteString|ISO-8859/i.test(e.message) ? 401 : 0, ''); }
      finally { clearTimeout(t); }
    },
    about: () => JSON.stringify({ mail: C.mail ? atob(C.mail) : '', phone: /iPhone/.test(ua) ? 'iPhone' : ios ? 'iPad' : 'Web', os: (/OS (\d+)_(\d+)/.exec(ua) || [])[1] && ios && /OS \d/.test(ua) ? 'iOS ' + /OS (\d+)_(\d+)/.exec(ua).slice(1).join('.') : navigator.platform || '' }),
    mail: (to, s, t) => { location.href = 'mailto:' + to + '?subject=' + encodeURIComponent(s) + '&body=' + encodeURIComponent(t); tell('mail', true); },
    news: () => JSON.stringify({ home: '', mine: 0, ...news() }),
    async newsCheck(min) {
      const n = news(); if (Date.now() - (n.at || 0) < min * 60000) return;
      try {
        const m = (await (await fetch('../update.json', { cache: 'no-cache' })).json()).note, ok = m && typeof m.id === 'string' && m.id && typeof m.en === 'string' && m.en, cut = Object.fromEntries(Object.entries(ok ? m : {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.slice(0, 280)]));
        const s = { ...n, at: Date.now(), feed: { version: 0, name: '', new: {}, ...(ok ? { note: cut } : {}) } }; if (!n.at && ok) s.old = m.id; // written before this person had the app
        set('raghif.news', JSON.stringify(s)); tell('news', true);
      } catch { /* tomorrow is fine */ }
    },
    newsHide() { const n = news(); if (n.feed?.note) set('raghif.news', JSON.stringify({ ...n, old: n.feed.note.id })); },
  };

  /* ---------- on an iPhone, first onto the home screen: Safari keeps a separate diary there, and clears one it has not seen for a week ---------- */
  const ar = /^ar/i.test(navigator.language || ''), T = ar ? {
    h: 'حط رغيف على الشاشة الرئيسية', p: 'خطوة واحدة قبل ما تبدأ. كده يفتح زي أي تطبيق، ويومياتك تفضل محفوظة.',
    s: [['دوس على زرار المشاركة', 'المربع اللي طالع منه سهم. لو مش شايفه، دوس على ••• الأول.'], ['اختار «إضافة إلى الشاشة الرئيسية»', 'انزل في القايمة لحد ما تلاقيها. اسمها بالإنجليزي Add to Home Screen.'], ['دوس «إضافة»', 'لو ظهر «فتح كتطبيق ويب»، سيبه شغال.'], ['افتح رغيف من الأيقونة الجديدة', 'ومن هنا ورايح افتحه منها دايمًا.']],
    app: 'لو مالقيتش الاختيار ده، افتح اللينك في Safari نفسه: إنت دلوقتي جوه تطبيق تاني.', skip: 'افتحه هنا للتجربة بس', name: 'رغيف',
  } : {
    h: 'Put Raghif on your home screen', p: 'One step before you start. It then opens like any other app, and your diary stays saved.',
    s: [['Tap the Share button', 'The square with an arrow coming out of it. If you cannot see it, tap ••• first.'], ['Choose "Add to Home Screen"', 'Scroll down the list until you find it.'], ['Tap "Add"', 'If you see "Open as Web App", leave it on.'], ['Open Raghif from the new icon', 'And always open it from there from now on.']],
    app: 'If that choice is missing, open the link in Safari itself: you are inside another app right now.', skip: 'Open it here, just to try', name: 'Raghif',
  };
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', T.name);
  if (ios && !inside && !sessionStorage.getItem('raghif.here')) document.addEventListener('DOMContentLoaded', () => {
    const e = (t, c, ...k) => { const x = document.createElement(t); if (c) x.className = c; x.append(...k); return x; }, g = e('div', 'gate'); g.lang = ar ? 'ar' : 'en'; g.dir = ar ? 'rtl' : 'ltr'; g.setAttribute('role', 'dialog'); g.setAttribute('aria-label', T.h);
    const img = e('img'); img.src = 'icon-192.png'; img.alt = ''; img.width = img.height = 88;
    const skip = e('button', '', T.skip); skip.onclick = () => { sessionStorage.setItem('raghif.here', '1'); g.remove(); document.documentElement.classList.remove('gated'); };
    g.append(e('div', 'gw', img, e('h1', '', T.h), e('p', '', T.p), e('ol', '', ...T.s.map(([a, b]) => e('li', '', e('div', '', e('b', '', a), e('span', '', b))))), e('p', 'gs', T.app), skip));
    document.documentElement.classList.add('gated'); document.body.append(g);
  });
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') navigator.serviceWorker?.register('sw.js').catch(() => {});
})();
