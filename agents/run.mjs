// Marrow agents: run by GitHub Actions on a schedule. No Claude needed.
// Usage: node run.mjs atlas echo   |   node run.mjs penny
import fs from 'node:fs';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const E = process.env;
const DATA = new URL('../data/', import.meta.url);
const save = (f, o) => fs.writeFileSync(new URL(f, DATA), JSON.stringify(o, null, 2));
const load = (f, d) => { try { return JSON.parse(fs.readFileSync(new URL(f, DATA))); } catch { return d; } };
const stamp = () => new Date().toISOString();

async function groq(prompt, model = 'llama-3.3-70b-versatile', json = false) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + E.GROQ_API_KEY },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.5, ...(json ? { response_format: { type: 'json_object' } } : {}) })
  });
  if (!r.ok) throw new Error('Groq ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return (await r.json()).choices[0].message.content.trim();
}

// ---------- Atlas: website visitors from Supabase ----------
async function atlas() {
  if (!E.SUPABASE_URL || !E.SUPABASE_SERVICE_KEY) return console.log('Atlas: missing Supabase secrets, skipped');
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/morrow_visits?select=id,at,vk,src&at=gte.${since}&limit=20000`, {
    headers: { apikey: E.SUPABASE_SERVICE_KEY, Authorization: 'Bearer ' + E.SUPABASE_SERVICE_KEY }
  });
  if (!r.ok) throw new Error('Supabase ' + r.status);
  const rows = await r.json(), by = {};
  for (const v of rows) {
    const d = new Date(v.at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const o = by[d] ||= { set: new Set(), ig: 0 };
    o.set.add(v.vk || String(v.id));
    if (/insta/i.test(v.src || '')) o.ig++;
  }
  const days = Object.keys(by).sort().map(d => ({ d, n: by[d].set.size, w: by[d].ig + ' from Instagram' }));
  const summary = days.length ? await groq(`You are Atlas, the website analyst for Marrow (marrow.team). Daily unique visitors, last 14 days (d=date, n=visitors, w=from Instagram): ${JSON.stringify(days)}. Plain text under 110 words, no markdown: the trend, the best day and why it might have been, 1 thing to try today.`) : 'No visits in the last 14 days.';
  save('atlas.json', { updated: stamp(), days, summary });
  console.log('Atlas done:', days.length, 'days');
  return { days, summary };
}

// ---------- Echo: Instagram views from Windsor.ai ----------
async function echo() {
  if (!E.WINDSOR_API_KEY) return console.log('Echo: missing WINDSOR_API_KEY, skipped');
  const u = 'https://connectors.windsor.ai/instagram?api_key=' + encodeURIComponent(E.WINDSOR_API_KEY) + '&date_preset=last_7d&fields=date,media_caption,media_views,media_reach,media_like_count';
  const r = await fetch(u);
  if (!r.ok) throw new Error('Windsor ' + r.status);
  const j = await r.json();
  const posts = (j.data || []).map(x => ({ d: String(x.date || ''), c: String(x.media_caption || '').slice(0, 60), v: +x.media_views || 0, r: +x.media_reach || 0, l: +x.media_like_count || 0 })).sort((a, b) => b.v - a.v);
  const summary = posts.length ? await groq(`You are Echo, the Instagram strategist for Marrow (marrow.team). Posts from the last 7 days (d=date, c=caption start, v=views, r=reach, l=likes): ${JSON.stringify(posts.slice(0, 25))}. Plain text under 130 words, no markdown: which posts won and why, what flopped, 2 video ideas for next week.`) : 'No posts in the last 7 days.';
  save('echo.json', { updated: stamp(), posts, summary });
  console.log('Echo done:', posts.length, 'posts');
  return { posts, summary };
}

// ---------- Mail ----------
const FROM = 'marrow.hassen@gmail.com';
let mailer = null;
function mail() {
  if (!E.GMAIL_APP_PASSWORD) return null;
  return mailer ||= nodemailer.createTransport({ service: 'gmail', auth: { user: FROM, pass: E.GMAIL_APP_PASSWORD } });
}
const LOGO = 'https://raw.githubusercontent.com/RichDotCom-ops/morrow/main/img/icon-180.png';
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function send(to, subject, text) {
  let logo = null;
  try { const r = await fetch(LOGO); if (r.ok) logo = Buffer.from(await r.arrayBuffer()); } catch {}
  const html = (logo ? '<img src="cid:marrowlogo" alt="Marrow" width="56" height="56" style="border-radius:12px;display:block;margin:0 0 14px">' : '') +
    text.split('\n\n').map(p => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>').join('');
  await mail().sendMail({ from: 'Hassen at Marrow <' + FROM + '>', to, subject, text, html,
    attachments: logo ? [{ filename: 'marrow-logo.png', content: logo, cid: 'marrowlogo' }] : [] });
}

// ---------- Penny: outreach to new agencies ----------
const BODY = (name, local) => `Hi ${name} team,

I'm Hassen, a student founder ${local ? 'here in Louisville' : 'in Louisville, KY'}. I built Marrow, a free meeting room with a memory for small teams.

You meet face to face (video or voice) like normal, and while you talk, Marrow's AI listens in the background. When the call ends, it has the decisions, who owns what, and the deadlines laid out as a plan. A week later you can just ask it "what did we promise the client?" and get the answer.

Could I have 15 minutes of your time this week? We'd hop on a call inside Marrow itself, so you see it work live on your own conversation instead of a slideshow. No cost, nothing to sign.

If it's easier, you can try it right now at https://marrow.team

Thanks,
Hassen
Founder, Marrow
marrow.team

If you'd rather not hear from me again, just reply "no thanks" and I won't email you again.`;

const hash = s => crypto.createHash('sha256').update(s.toLowerCase().trim()).digest('hex').slice(0, 16);
const CITIES = ['Louisville, KY', 'Lexington, KY', 'Cincinnati, OH', 'Indianapolis, IN', 'Nashville, TN', 'Columbus, OH', 'St. Louis, MO', 'Knoxville, TN'];

async function penny() {
  if (!mail()) return console.log('Penny: missing GMAIL_APP_PASSWORD, skipped');
  const log = load('penny.json', { sentHashes: [], domainHashes: [], days: [] });
  const city = CITIES[log.days.length % CITIES.length];
  const raw = await groq(`Search the web and find 15 real small marketing, design, branding, web or creative agencies (2 to 50 people) in ${city}. For each, give the agency name, its website, and a business email address that is printed on that agency's own website (contact page, footer or homepage). Never guess an address. Reply ONLY with JSON: {"agencies":[{"name":"","site":"https://...","email":""}]}`, 'groq/compound', false);
  let list = [];
  try { list = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).agencies || []; } catch { console.log('Penny: could not read search result'); }
  const sent = [], skipped = [];
  for (const a of list) {
    if (sent.length >= 10) break;
    const email = String(a.email || '').trim(), site = String(a.site || '');
    const domain = (() => { try { return new URL(site).hostname.replace(/^www\./, ''); } catch { return ''; } })();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !domain) { skipped.push([a.name, 'bad data']); continue; }
    if (/@(gmail|yahoo|hotmail|outlook|icloud|aol)\./i.test(email)) { skipped.push([a.name, 'personal address']); continue; }
    if (log.sentHashes.includes(hash(email)) || log.domainHashes.includes(hash(domain))) { skipped.push([a.name, 'already emailed']); continue; }
    // Safety check: the address must really appear on the agency's own website.
    let found = false;
    for (const p of ['', '/contact', '/contact-us', '/about']) {
      try {
        const r = await fetch('https://' + domain + p, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (r.ok && (await r.text()).toLowerCase().includes(email.toLowerCase())) { found = true; break; }
      } catch {}
    }
    if (!found) { skipped.push([a.name, 'email not on their site']); continue; }
    try {
      await send(email, '15 minutes to show you Marrow?', BODY(a.name, city.startsWith('Louisville')));
      log.sentHashes.push(hash(email)); log.domainHashes.push(hash(domain));
      sent.push({ name: a.name, city });
    } catch (e) { skipped.push([a.name, 'send failed']); }
  }
  log.days.unshift({ date: stamp().slice(0, 10), city, sent, skipped: skipped.map(s => s[0] + ': ' + s[1]) });
  log.days = log.days.slice(0, 30);
  save('penny.json', log);
  console.log('Penny done:', sent.length, 'sent,', skipped.length, 'skipped');
}

// ---------- Daily report email to Hassen ----------
async function report(a, e) {
  if (!mail()) return;
  const p = load('penny.json', { days: [] }).days[0];
  const t = `Morning Hassen,

Atlas (website): ${a ? a.summary : 'no data today.'}

Echo (Instagram): ${e ? e.summary : 'no data today.'}

Penny (outreach): ${p ? p.sent.length + ' emails on ' + p.date + ' (' + p.city + ').' : 'nothing sent yet.'}

Marrow Agents, running on GitHub
https://richdotcom-ops.github.io/marrow-agents`;
  await send(FROM, 'Marrow agents report, ' + new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/New_York' }), t);
}

const jobs = process.argv.slice(2);
let a, e;
for (const j of jobs) {
  try {
    if (j === 'atlas') a = await atlas();
    if (j === 'echo') e = await echo();
    if (j === 'penny') await penny();
    if (j === 'report') await report(a, e);
  } catch (err) { console.log(j, 'failed:', err.message); }
}
