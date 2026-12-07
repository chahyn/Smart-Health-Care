/* SmartCare — client web unique. Tous les appels passent par l'API Gateway (/api/...). */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const API = '/api';
let session = JSON.parse(sessionStorage.getItem('session') || 'null');
let PAT = {}; // id -> "Prénom Nom"
let currentTab = null, timers = [], es = null, esWf = null;
const liveState = { readings: {}, series: {}, alerts: [] };

/* ------------------------------ HTTP helpers ------------------------------ */
async function api(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { ...(opts.body && !(opts.headers || {})['Content-Type'] ? { 'Content-Type': 'application/json' } : {}),
    Authorization: `Bearer ${session.token}`, ...(opts.headers || {}) } });
  if (r.status === 401) { logout(); throw new Error('Session expirée'); }
  return r;
}
async function json(path, opts) {
  const r = await api(path, opts);
  if (r.status === 204) return null;
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
async function gql(query, variables) {
  const d = await json('/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) });
  if (d.errors) throw new Error(d.errors.map((e) => e.message).join('; '));
  return d.data;
}

/* ------------------------------ Login / shell ------------------------------ */
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(f)) });
  const d = await r.json();
  if (!r.ok) { $('#loginErr').textContent = d.error; return; }
  session = d; sessionStorage.setItem('session', JSON.stringify(d)); boot();
});
document.querySelectorAll('.demo a').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const f = $('#loginForm'); f.username.value = a.dataset.u; f.password.value = a.dataset.p; }));
$('#logout').onclick = logout;
function logout() { sessionStorage.clear(); session = null; es?.close(); esWf?.close(); location.reload(); }

const TABS = {
  dashboard: { label: 'Tableau de bord', proto: 'GraphQL', roles: ['admin', 'medecin'], render: viewDashboard },
  rdv:       { label: 'Rendez-vous',     proto: 'REST',    roles: ['admin', 'medecin', 'patient'], render: viewRdv },
  assurance: { label: 'Assurance CNAM',  proto: 'SOAP',    roles: ['admin', 'medecin'], render: viewAssurance },
  telemetrie:{ label: 'Télémétrie',      proto: 'gRPC',    roles: ['admin', 'medecin'], render: viewTelemetry },
  workflow:  { label: 'Workflow urgence',proto: 'orchestré', roles: ['admin', 'medecin'], render: viewWorkflow },
  docs:      { label: 'Contrats API',    proto: '',        roles: ['admin', 'medecin'], render: viewDocs },
};
async function boot() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#whoami').textContent = `${session.user.name} · ${session.user.role}`;
  const tabs = Object.entries(TABS).filter(([, t]) => t.roles.includes(session.user.role));
  $('#tabs').innerHTML = tabs.map(([k, t]) => `<button data-t="${k}">${t.label}${t.proto ? `<span class="proto">${t.proto}</span>` : ''}</button>`).join('');
  $('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.t); };
  if (session.user.role !== 'patient') { try { (await gql('{ patients { id nom prenom } }')).patients.forEach((p) => PAT[p.id] = `${p.prenom} ${p.nom}`); } catch {} startLive(); }
  else PAT[session.user.patientId] = session.user.name;
  go(tabs[0][0]); refreshHealth(); setInterval(refreshHealth, 15000);
}
function go(tab) {
  currentTab = tab; timers.forEach(clearInterval); timers = [];
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
  $('#view').innerHTML = ''; TABS[tab].render($('#view'));
}
async function refreshHealth() {
  try { const h = await (await fetch(`${API}/health`)).json();
    $('#health').innerHTML = Object.entries(h).map(([k, v]) => `<span class="${v === 'UP' ? 'up' : 'down'}">● ${k}</span>`).join(''); } catch {}
}
const pname = (id) => PAT[id] ? `${PAT[id]} (${id})` : id;
const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const patOptions = () => Object.keys(PAT).sort().map((id) => [id, pname(id)]);

/* ------------------------------ 1. Dashboard (GraphQL) ------------------------------ */
function viewDashboard(root) {
  root.innerHTML = `
  <div class="head"><h2>Tableau de bord médical <span class="proto">GraphQL</span></h2><span class="muted" id="dbRefresh"></span></div>
  <div class="grid g3" id="stats"></div>
  <div class="card" style="margin:1rem 0"><div class="row">
    <label>Recherche <input id="fSearch" placeholder="nom, prénom, id…"></label>
    <label>Service <select id="fService"><option value="">Tous</option></select></label>
    <label>Niveau de risque <select id="fRisk"><option value="">Tous</option><option>FAIBLE</option><option>MOYEN</option><option>ELEVE</option><option>CRITIQUE</option></select></label>
  </div></div>
  <div class="grid g-side">
    <div class="card"><h3>Patients</h3><div id="plist"></div><details><summary>Requête GraphQL envoyée</summary><pre class="code" id="qShown"></pre></details></div>
    <div class="card" id="detail"><p class="muted">Sélectionnez un patient pour charger son dossier en une seule requête (profil, constantes, alertes, traitement, historique).</p></div>
  </div>
  <div class="card" style="margin-top:1rem"><h3>Fiches d'intervention d'urgence <span class="proto">générées par l'orchestrateur</span></h3><div id="fiches"></div></div>
  <div class="card" style="margin-top:1rem"><h3>Console GraphQL</h3>
    <textarea id="gqlIn">{
  patients(service: "Cardiologie") {
    nom prenom risque
    constantesVitales(last: 2) { frequenceCardiaque spo2 }
  }
}</textarea><div style="margin:.5rem 0"><button class="btn primary" id="gqlRun">Exécuter</button></div><pre class="code" id="gqlOut">{ }</pre></div>`;
  gql('{ services }').then((d) => { $('#fService').insertAdjacentHTML('beforeend', d.services.map((s) => `<option>${esc(s)}</option>`).join('')); });
  let selected = null, offset = 0;

  const listQ = `query Liste($service:String,$risque:NiveauRisque,$q:String){
  patients(service:$service, risque:$risque, recherche:$q){
    id nom prenom age service pathologie risque
    constantesVitales(last:1){ frequenceCardiaque spo2 temperature }
    alertes(last:5){ severite traitee }
  }
  statistiques{ totalPatients alertesNonTraitees parRisque{ risque total } }
  fichesIntervention(limit:6){ id creeLe typeAlerte severite message droitsOuverts tauxRemboursement actionType actionReference actionDetail statut patient{ id nom prenom } }
}`;
  async function loadList() {
    const vars = { service: $('#fService').value || null, risque: $('#fRisk').value || null, q: $('#fSearch').value || null };
    $('#qShown').textContent = listQ + '\n// variables : ' + JSON.stringify(vars);
    const d = await gql(listQ, vars);
    const crit = d.statistiques.parRisque.filter((r) => ['ELEVE', 'CRITIQUE'].includes(r.risque)).reduce((n, r) => n + r.total, 0);
    $('#stats').innerHTML = [['Patients suivis', d.statistiques.totalPatients], ['Risque élevé / critique', crit], ['Alertes non traitées', d.statistiques.alertesNonTraitees]]
      .map(([l, n]) => `<div class="card stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');
    $('#plist').innerHTML = d.patients.length ? `<table><tr><th>Patient</th><th>Service</th><th>FC</th><th>SpO₂</th><th>Risque</th></tr>${d.patients.map((p) => {
      const v = p.constantesVitales[0] || {}; const open = p.alertes.filter((a) => !a.traitee).length;
      return `<tr class="click ${p.id === selected ? 'sel' : ''}" data-id="${p.id}"><td><b>${esc(p.prenom)} ${esc(p.nom)}</b><br><span class="muted">${p.id} · ${p.age} ans · ${esc(p.pathologie)}</span></td>
        <td>${esc(p.service)}</td><td class="vit">${v.frequenceCardiaque ?? '–'}</td><td class="vit">${v.spo2 ?? '–'}%</td>
        <td><span class="badge b-${p.risque}">${p.risque}</span>${open ? ` <span class="badge b-WARNING">${open} alerte${open > 1 ? 's' : ''}</span>` : ''}</td></tr>`; }).join('')}</table>` : '<p class="muted">Aucun patient ne correspond.</p>';
    $('#fiches').innerHTML = d.fichesIntervention.length ? d.fichesIntervention.map((f) => `<div class="it" style="padding:.6rem 0;border-bottom:1px solid var(--line)">
      <span class="badge b-${f.severite}">${f.severite}</span> <b>${esc(f.typeAlerte)}</b> — ${esc(f.patient.prenom)} ${esc(f.patient.nom)} <span class="muted">· ${new Date(f.creeLe).toLocaleTimeString()} · ${f.id}</span><br>
      <span class="muted">${esc(f.message)}</span><br>
      Action : <b>${esc(f.actionType)}</b> ${esc(f.actionReference)} — ${esc(f.actionDetail || '')}<br>
      Couverture CNAM : ${f.droitsOuverts ? `<span class="badge b-OK">droits ouverts · ${f.tauxRemboursement}%</span>` : '<span class="badge b-CRITICAL">droits non ouverts</span>'}</div>`).join('')
      : '<p class="muted">Aucune intervention. Simulez un incident dans l\'onglet Télémétrie.</p>';
    $('#dbRefresh').textContent = 'Actualisé ' + new Date().toLocaleTimeString();
  }
  const detailQ = `query Dossier($id:ID!,$limit:Int,$offset:Int){
  patient(id:$id){
    id nom prenom age sexe service pathologie risque telephone
    constantesVitales(last:8){ horodatage frequenceCardiaque spo2 temperature tensionSystolique tensionDiastolique }
    alertes(last:5){ id type severite message horodatage traitee }
    traitementEnCours{ nom dosage frequence }
    historiqueSoins(limit:$limit, offset:$offset){ total items{ date type description praticien } }
  }
}`;
  async function loadDetail() {
    if (!selected) return;
    const p = (await gql(detailQ, { id: selected, limit: 3, offset })).patient;
    const pts = p.constantesVitales.slice().reverse().map((c) => c.frequenceCardiaque || 0);
    const v = p.constantesVitales[0] || {};
    $('#detail').innerHTML = `<h3>${esc(p.prenom)} ${esc(p.nom)} <span class="badge b-${p.risque}">${p.risque}</span></h3>
      <p class="muted">${p.sexe} · ${p.age} ans · ${esc(p.service)} · ${esc(p.pathologie)} · ${esc(p.telephone || '')}</p>
      <h3>Constantes vitales</h3><dl class="kv"><dt>FC</dt><dd>${v.frequenceCardiaque ?? '–'} bpm</dd><dt>SpO₂</dt><dd>${v.spo2 ?? '–'} %</dd><dt>Température</dt><dd>${v.temperature ?? '–'} °C</dd><dt>Tension</dt><dd>${v.tensionSystolique ?? '–'}/${v.tensionDiastolique ?? '–'} mmHg</dd></dl>
      ${spark(pts, '#0e5f5c')}
      <h3 style="margin-top:.8rem">Alertes récentes</h3>${p.alertes.length ? p.alertes.map((a) => `<div class="it" style="font-size:13px"><span class="badge b-${a.severite}">${a.severite}</span> ${esc(a.type)} — ${esc(a.message)} <span class="muted">${new Date(a.horodatage).toLocaleString()}</span>
        ${a.traitee ? '<span class="badge b-OK">traitée</span>' : `<button class="btn small" data-ack="${a.id}">Acquitter</button>`}</div>`).join('') : '<p class="muted">Aucune alerte.</p>'}
      <h3 style="margin-top:.8rem">Traitement en cours</h3><ul style="margin:0;padding-left:1.1rem">${p.traitementEnCours.map((m) => `<li>${esc(m.nom)} ${esc(m.dosage)} — ${esc(m.frequence)}</li>`).join('')}</ul>
      <h3 style="margin-top:.8rem">Historique de soins <span class="muted" style="font-size:12px">(${p.historiqueSoins.total})</span></h3>
      ${p.historiqueSoins.items.map((h) => `<div style="font-size:13px"><b>${h.date}</b> · ${esc(h.type)} — ${esc(h.description)} <span class="muted">(${esc(h.praticien)})</span></div>`).join('')}
      <div style="margin-top:.4rem"><button class="btn small" id="hPrev" ${offset === 0 ? 'disabled' : ''}>←</button> <button class="btn small" id="hNext" ${offset + 3 >= p.historiqueSoins.total ? 'disabled' : ''}>→</button></div>`;
    $('#hPrev')?.addEventListener('click', () => { offset = Math.max(0, offset - 3); loadDetail(); });
    $('#hNext')?.addEventListener('click', () => { offset += 3; loadDetail(); });
    $('#detail').querySelectorAll('[data-ack]').forEach((b) => b.onclick = async () => { await gql('mutation($p:ID!,$a:ID!){acquitterAlerte(patientId:$p,alerteId:$a){id}}', { p: selected, a: b.dataset.ack }); loadDetail(); loadList(); });
  }
  $('#plist').onclick = (e) => { const tr = e.target.closest('tr[data-id]'); if (!tr) return; selected = tr.dataset.id; offset = 0; loadDetail(); loadList(); };
  ['fSearch', 'fService', 'fRisk'].forEach((id) => $('#' + id).addEventListener(id === 'fSearch' ? 'input' : 'change', loadList));
  $('#gqlRun').onclick = async () => { try { $('#gqlOut').textContent = JSON.stringify(await json('/graphql', { method: 'POST', body: JSON.stringify({ query: $('#gqlIn').value }) }), null, 2); } catch (e) { $('#gqlOut').textContent = e.message; } };
  loadList(); timers.push(setInterval(() => { loadList(); loadDetail(); }, 5000));
}
function spark(vals, color) {
  if (vals.length < 2) return '';
  const mn = Math.min(...vals) - 2, mx = Math.max(...vals) + 2, w = 300, h = 40;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * w},${h - ((v - mn) / (mx - mn || 1)) * h}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5"/></svg>`;
}

/* ------------------------------ 2. Rendez-vous (REST) ------------------------------ */
function viewRdv(root) {
  const isPatient = session.user.role === 'patient';
  let pid = isPatient ? session.user.patientId : 'P001', slotSel = null, meds = [];
  root.innerHTML = `<div class="head"><h2>Portail patient &amp; rendez-vous <span class="proto">REST</span></h2>
    ${isPatient ? `<b>${esc(session.user.name)}</b>` : `<div style="min-width:240px"><label>Patient ${sel('rPat', patOptions(), pid)}</label></div>`}</div>
  <div class="grid g2">
    <div class="card"><h3>Prendre un rendez-vous</h3>
      <div class="row"><label>Spécialité <select id="rSpec"><option value="">Toutes</option></select></label><label>Motif <input id="rMotif" placeholder="Consultation de suivi"></label></div>
      <div id="slots" style="margin:.6rem 0;max-height:260px;overflow:auto"></div>
      <button class="btn primary" id="rBook" disabled>Réserver</button> <span id="rSel" class="muted"></span>
    </div>
    <div class="card"><h3>Mes rendez-vous</h3><div id="appts"></div></div>
    <div class="card"><h3>Ordonnances &amp; prescriptions</h3><div id="rx"></div></div>
    <div class="card"><h3>Profil &amp; coordonnées</h3><form id="prof"></form></div>
  </div><div class="trace" id="trace">Dernier appel REST : —</div>`;
  const call = async (m, p, body) => { const r = await api('/rest' + p, { method: m, body: body ? JSON.stringify(body) : undefined });
    $('#trace').textContent = `${m} /api/rest${p} → ${r.status}`; if (r.status === 204) return null; const d = await r.json(); if (!r.ok) throw new Error(d.error); return d; };
  const loadSlots = async () => {
    const spec = $('#rSpec').value; const s = await call('GET', `/slots${spec ? `?specialite=${encodeURIComponent(spec)}` : ''}`);
    const byDay = {}; s.forEach((x) => (byDay[`${x.date} · ${x.medecin}`] ||= []).push(x));
    $('#slots').innerHTML = Object.entries(byDay).map(([k, v]) => `<div style="margin:.4rem 0"><span class="muted" style="font-size:12px">${esc(k)}</span><br>${v.map((x) => `<span class="slot ${x.id === slotSel ? 'on' : ''}" data-id="${x.id}">${x.heure}</span>`).join('')}</div>`).join('') || '<p class="muted">Aucun créneau.</p>';
    return s;
  };
  const loadAppts = async () => {
    const a = await call('GET', `/appointments?patientId=${pid}`);
    $('#appts').innerHTML = a.length ? `<table>${a.map((x) => `<tr><td><b>${x.date} ${x.heure}</b> ${x.urgent ? '<span class="badge b-CRITICAL">URGENT</span>' : ''}<br><span class="muted">${esc(x.medecin)} — ${esc(x.motif)}</span></td>
      <td><span class="badge b-${x.statut}">${x.statut}</span></td><td>${x.statut === 'ANNULE' ? '' : `<button class="btn small" data-mv="${x.id}">Déplacer</button> <button class="btn small danger" data-del="${x.id}">Annuler</button>`}</td></tr>`).join('')}</table>` : '<p class="muted">Aucun rendez-vous.</p>';
  };
  const loadRx = async () => { const r = await call('GET', `/patients/${pid}/prescriptions`);
    $('#rx').innerHTML = r.map((x) => `<div><b>${x.id}</b> · ${x.date} · ${esc(x.medecin)}<ul style="margin:.2rem 0 .6rem;padding-left:1.1rem">${x.medicaments.map((m) => `<li>${esc(m.nom)} ${esc(m.dosage)} — ${esc(m.posologie)}</li>`).join('')}</ul></div>`).join('') || '<p class="muted">Aucune prescription.</p>'; };
  const loadProfile = async () => { const p = await call('GET', `/patients/${pid}`);
    $('#prof').innerHTML = `<p class="muted">${esc(p.prenom)} ${esc(p.nom)} · né(e) le ${p.dateNaissance} · CNAM ${p.matriculeCNAM}</p>
      <label>Téléphone <input name="telephone" value="${esc(p.telephone)}"></label><label>E-mail <input name="email" value="${esc(p.email)}"></label><label>Adresse <input name="adresse" value="${esc(p.adresse)}"></label>
      <button class="btn primary">Enregistrer</button> <span id="profOk" class="muted"></span>`; };
  const loadAll = () => Promise.all([loadAppts(), loadRx(), loadProfile(), loadSlots()]).catch((e) => ($('#trace').textContent = e.message));
  call('GET', '/medecins').then((m) => $('#rSpec').insertAdjacentHTML('beforeend', [...new Set(m.map((x) => x.specialite))].map((s) => `<option>${esc(s)}</option>`).join('')));
  $('#rPat')?.addEventListener('change', (e) => { pid = e.target.value; slotSel = null; loadAll(); });
  $('#rSpec').onchange = loadSlots;
  $('#slots').onclick = (e) => { const s = e.target.closest('.slot'); if (!s) return; slotSel = s.dataset.id; $('#rBook').disabled = false; $('#rSel').textContent = slotSel; document.querySelectorAll('.slot').forEach((x) => x.classList.toggle('on', x === s)); };
  $('#rBook').onclick = async () => { try { await call('POST', '/appointments', { patientId: pid, slotId: slotSel, motif: $('#rMotif').value || undefined }); slotSel = null; $('#rBook').disabled = true; $('#rSel').textContent = ''; loadAll(); } catch (e) { alert(e.message); loadSlots(); } };
  $('#appts').onclick = async (e) => {
    const d = e.target.dataset;
    if (d.del && confirm('Annuler ce rendez-vous ?')) { await call('DELETE', `/appointments/${d.del}`); loadAll(); }
    if (d.mv) { if (!slotSel) return alert('Choisissez d\'abord un nouveau créneau dans la liste de gauche, puis cliquez sur « Déplacer ».');
      try { await call('PUT', `/appointments/${d.mv}`, { slotId: slotSel, motif: $('#rMotif').value || undefined }); slotSel = null; $('#rBook').disabled = true; loadAll(); } catch (er) { alert(er.message); } }
  };
  $('#prof').onsubmit = async (e) => { e.preventDefault(); await call('PUT', `/patients/${pid}`, Object.fromEntries(new FormData(e.target))); $('#profOk').textContent = 'Enregistré ✓'; };
  loadAll();
}

/* ------------------------------ 3. Assurance (SOAP) ------------------------------ */
const NS = 'http://smarthealth.tn/dossier-patient';
const ACTES = [['C', 'C — Consultation généraliste (80 %)'], ['CS', 'CS — Consultation spécialiste (80 %)'], ['K', 'K — Acte chirurgical (80 %)'], ['Z', 'Z — Imagerie (50 %)'], ['AMI', 'AMI — Soins infirmiers (50 %)'], ['URG', 'URG — Urgence à domicile (100 %)']];
const MATRICULE = { P001: '10234567', P002: '10345678', P003: '10456789', P004: '10567890', P005: '10678901' };
function xmlToObj(n) {
  const kids = [...n.children]; if (!kids.length) return n.textContent;
  const o = {}; kids.forEach((k) => { const v = xmlToObj(k), name = k.localName; if (name in o) { if (!Array.isArray(o[name])) o[name] = [o[name]]; o[name].push(v); } else o[name] = v; });
  return o;
}
async function soapCall(op, fields) {
  const body = Object.entries(fields).map(([k, v]) => `<d:${k}>${esc(v)}</d:${k}>`).join('');
  const req = `<?xml version="1.0" encoding="UTF-8"?>\n<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:d="${NS}">\n  <soap:Body>\n    <d:${op}Request>${body}</d:${op}Request>\n  </soap:Body>\n</soap:Envelope>`;
  const r = await api('/soap', { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${NS}/${op}"` }, body: req });
  const text = await r.text(); const doc = new DOMParser().parseFromString(text, 'text/xml');
  const fault = doc.getElementsByTagNameNS('*', 'Fault')[0];
  if (fault) throw Object.assign(new Error(fault.getElementsByTagName('faultstring')[0]?.textContent || 'SOAP Fault'), { req, res: text });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { req, res: text });
  return { data: xmlToObj(doc.getElementsByTagNameNS('*', 'Body')[0].firstElementChild), req, res: text };
}
function renderSoap(target, out) {
  const fmt = (o) => typeof o !== 'object' ? esc(o) : Array.isArray(o) ? o.map(fmt).join('') : `<dl class="kv">${Object.entries(o).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === 'object' ? fmt(v) : esc(v)}</dd>`).join('')}</dl>`;
  const hist = out.data.acte;
  const main = hist !== undefined || 'idPatient' in out.data && !('droitsOuverts' in out.data) ? `<p><b>${esc(out.data.assure)}</b> (${esc(out.data.idPatient)})</p><table><tr><th>Feuille</th><th>Date</th><th>Acte</th><th>Médecin</th><th>Total</th><th>Remb.</th></tr>${[].concat(hist || []).map((a) => `<tr><td class="mono">${esc(a.numeroFeuille)}</td><td>${a.dateActe}</td><td>${esc(a.codeActe)}</td><td>${esc(a.medecin)}</td><td>${a.montantTotal}</td><td>${a.montantRembourse} (${a.tauxRemboursement}%)</td></tr>`).join('')}</table>` : fmt(out.data);
  target.innerHTML = `${main}<details><summary>Enveloppe SOAP — requête</summary><pre class="code">${esc(out.req)}</pre></details><details><summary>Enveloppe SOAP — réponse</summary><pre class="code">${esc(out.res)}</pre></details>`;
}
function viewAssurance(root) {
  const today = new Date().toISOString().slice(0, 10);
  root.innerHTML = `<div class="head"><h2>Dossier patient &amp; assurance maladie <span class="proto">SOAP</span></h2><div style="min-width:260px"><label>Patient ${sel('aPat', patOptions(), 'P001')}</label></div></div>
  <div class="grid g2">
    <div class="card"><h3>verifierDroitsCNAM</h3><label>Acte (lettre-clé) ${sel('a1', ACTES, 'CS')}</label><button class="btn primary" id="b1">Vérifier les droits</button><div id="o1" style="margin-top:.6rem"></div></div>
    <div class="card"><h3>emettreFeuilleDeSoins</h3><div class="row"><label>Acte ${sel('a2', ACTES, 'CS')}</label><label>Date <input id="d2" type="date" value="${today}"></label></div>
      <div class="row"><label>Médecin <input id="m2" value="Dr. Karim Haddad"></label><label>Coefficient <input id="c2" type="number" min="1" value="1"></label></div><button class="btn primary" id="b2">Émettre la feuille</button><div id="o2" style="margin-top:.6rem"></div></div>
    <div class="card"><h3>consulterHistorique</h3><button class="btn primary" id="b3">Consulter l'historique certifié</button><div id="o3" style="margin-top:.6rem"></div></div>
    <div class="card"><h3>comparerGaranties</h3><div class="row"><label>Prise en charge 1 ${sel('a4', ACTES, 'CS')}</label><label>Prise en charge 2 ${sel('a5', ACTES, 'Z')}</label></div><button class="btn primary" id="b4">Comparer</button><div id="o4" style="margin-top:.6rem"></div></div>
  </div>`;
  const run = (btn, out, op, fields) => $(btn).onclick = async () => { $(out).innerHTML = '<span class="muted">Appel SOAP…</span>';
    try { renderSoap($(out), await soapCall(op, fields())); } catch (e) { $(out).innerHTML = `<div class="err">SOAP Fault : ${esc(e.message)}</div>${e.req ? `<details><summary>Enveloppe de la requête</summary><pre class="code">${esc(e.req)}</pre></details><details><summary>Réponse brute</summary><pre class="code">${esc(e.res)}</pre></details>` : ''}`; } };
  const P = () => $('#aPat').value;
  run('#b1', '#o1', 'verifierDroitsCNAM', () => ({ idPatient: P(), matriculeCNAM: MATRICULE[P()] || '', codeActe: $('#a1').value }));
  run('#b2', '#o2', 'emettreFeuilleDeSoins', () => ({ idPatient: P(), codeActe: $('#a2').value, dateActe: $('#d2').value, medecin: $('#m2').value, coefficient: $('#c2').value }));
  run('#b3', '#o3', 'consulterHistorique', () => ({ idPatient: P() }));
  run('#b4', '#o4', 'comparerGaranties', () => ({ idPatient: P(), codeActe1: $('#a4').value, codeActe2: $('#a5').value }));
}

/* ------------------------------ 4. Télémétrie (gRPC → SSE) ------------------------------ */
function startLive() {
  es?.close(); es = new EventSource(`${API}/telemetry/stream?token=${session.token}`);
  es.onopen = () => $('#conn').classList.add('live'); es.onerror = () => $('#conn').classList.remove('live');
  es.addEventListener('reading', (e) => { const r = JSON.parse(e.data); liveState.readings[r.patientId] = r;
    const s = (liveState.series[r.patientId] ||= []); s.push(r.heartRate); if (s.length > 40) s.shift(); if (currentTab === 'telemetrie') paintMonitor(r.patientId); });
  es.addEventListener('alert', (e) => { const a = JSON.parse(e.data); liveState.alerts.unshift(a); liveState.alerts = liveState.alerts.slice(0, 30);
    if (a.severity === 'CRITICAL') { $('#alertBar').classList.remove('hidden'); $('#alertBar').innerHTML = `<span>🚨 ALERTE CRITIQUE — ${esc(a.type)} — ${esc(pname(a.patientId))} : ${esc(a.message)}</span><button class="btn small" onclick="this.parentNode.classList.add('hidden')">Fermer</button>`; }
    if (currentTab === 'telemetrie') { paintFeed(); const m = $(`#mon-${a.patientId}`); if (m) { m.classList.add('alarm'); setTimeout(() => m.classList.remove('alarm'), 5000); } } });
}
function paintMonitor(id) {
  const m = $(`#mon-${id}`); const r = liveState.readings[id]; if (!m || !r) return;
  const s = liveState.series[id] || []; const mn = Math.min(...s, 40), mx = Math.max(...s, 130);
  const pts = s.map((v, i) => `${(i / Math.max(1, 39)) * 300},${42 - ((v - mn) / (mx - mn || 1)) * 40}`).join(' ');
  m.querySelector('.hr').innerHTML = `${r.heartRate}<small> bpm</small>`;
  m.querySelector('.vals').innerHTML = `<div>SpO₂<b>${r.spo2}%</b></div><div>Temp<b>${r.temperature.toFixed(1)}°</b></div><div>FR<b>${r.respRate}</b></div><div>TA<b>${r.systolic}/${r.diastolic}</b></div>`;
  m.querySelector('svg').innerHTML = `<polyline points="${pts}"/>`;
  m.querySelector('.fall').textContent = r.fallDetected ? '⚠ CHUTE' : '';
}
function paintFeed() {
  const f = $('#feed'); if (!f) return;
  f.innerHTML = liveState.alerts.length ? liveState.alerts.map((a) => `<div class="it"><span class="badge b-${a.severity}">${a.severity}</span> <b>${esc(a.type)}</b> — ${esc(pname(a.patientId))}<br><span class="muted">${esc(a.message)} · ${new Date(a.timestamp).toLocaleTimeString()}</span></div>`).join('') : '<p class="muted">Aucune alerte reçue pour le moment.</p>';
}
function viewTelemetry(root) {
  const ids = Object.keys(PAT).sort();
  root.innerHTML = `<div class="head"><h2>Télémétrie médicale temps réel <span class="proto">gRPC streaming</span></h2><span class="muted">Capteurs IoT virtuels → service gRPC → Gateway (SSE) → navigateur</span></div>
  <div class="grid g3">${ids.map((id) => `<div class="mon" id="mon-${id}"><div class="nm"><span>${esc(pname(id))}</span><span class="fall" style="color:#ff6a55"></span></div><div class="hr">–<small> bpm</small></div><svg viewBox="0 0 300 42" preserveAspectRatio="none"></svg><div class="vals"></div></div>`).join('')}</div>
  <div class="grid g2" style="margin-top:1rem">
    <div class="card"><h3>Simuler un incident</h3><p class="muted">Injecte une mesure anormale via l'appel gRPC unaire <span class="mono">InjectReading</span>. Une alerte CRITICAL déclenche automatiquement le workflow d'urgence.</p>
      <div class="row"><label>Patient ${sel('tPat', patOptions(), 'P001')}</label><label>Scénario ${sel('tSc', [['crise_cardiaque', 'Crise cardiaque (FC 192)'], ['detresse_respiratoire', 'Détresse respiratoire (SpO₂ 82 %)'], ['chute', 'Chute détectée'], ['fievre', 'Fièvre élevée (40,1 °C)']], 'crise_cardiaque')}</label></div>
      <button class="btn alarm" id="tGo" style="margin-top:.6rem">Déclencher l'incident</button> <span id="tRes" class="muted"></span></div>
    <div class="card"><h3>Alertes reçues</h3><div class="feed" id="feed"></div></div></div>`;
  ids.forEach(paintMonitor); paintFeed();
  $('#tGo').onclick = async () => { try { const r = await json('/telemetry/inject', { method: 'POST', body: JSON.stringify({ patientId: $('#tPat').value, scenario: $('#tSc').value }) }); $('#tRes').textContent = `gRPC OK — ${r.alertsRaised} alerte(s) levée(s)${r.alertsRaised ? '' : ' (anti-flood : déjà signalée il y a moins de 20 s)'}`; } catch (e) { $('#tRes').textContent = e.message; } };
}

/* ------------------------------ 5. Workflow (orchestrateur) ------------------------------ */
function viewWorkflow(root) {
  root.innerHTML = `<div class="head"><h2>Workflow de prise en charge d'une alerte à domicile</h2></div>
  <div class="card"><div class="flow"><span class="pt gRPC">gRPC</span> alerte critique → <span class="pt SOAP">SOAP</span> droits CNAM → <span class="pt REST">REST</span> ambulance / créneau d'urgence → <span class="pt GraphQL">GraphQL</span> fiche d'intervention</div></div>
  <div id="execs" style="margin-top:1rem" class="grid"></div>`;
  const data = new Map();
  const paint = () => { $('#execs').innerHTML = [...data.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map((e) => `<div class="card"><div class="head" style="margin:0"><h3 style="margin:0">${e.id} — ${esc(e.alert.type)} · ${esc(pname(e.patientId))}</h3><span class="badge b-${e.status}">${e.status}</span></div>
    <p class="muted" style="margin:.2rem 0">${esc(e.alert.message)}</p>
    <div class="steps">${e.steps.map((s) => `<div class="step ${s.status}"><span class="pt ${s.protocol}">${s.protocol}</span><div><b>${esc(s.name)}</b><div class="d">${s.error ? `<span class="err">${esc(s.error)}</span>` : s.output ? Object.entries(s.output).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `${esc(k)}=${esc(v)}`).join(' · ') : ''}</div></div><span class="muted mono">${s.durationMs ?? '…'} ms</span></div>`).join('')}</div>
    ${e.summary ? `<p style="margin:.6rem 0 0">✔ Fiche <b>${e.summary.ficheId}</b> disponible sur le tableau de bord — action <b>${e.summary.action}</b> (${e.summary.reference})${e.summary.droitsOuverts ? '' : ' — <span class="err">droits CNAM non ouverts</span>'}</p>` : ''}</div>`).join('') || '<div class="card muted">Aucune exécution. Simulez un incident critique dans l\'onglet Télémétrie, ou attendez une anomalie des capteurs.</div>'; };
  json('/orchestrator/executions').then((l) => { l.forEach((e) => data.set(e.id, e)); paint(); });
  esWf?.close(); esWf = new EventSource(`${API}/orchestrator/events?token=${session.token}`);
  esWf.addEventListener('execution', (ev) => { const e = JSON.parse(ev.data); data.set(e.id, e); if (currentTab === 'workflow') paint(); });
  const stop = new MutationObserver(() => { if (currentTab !== 'workflow') { esWf?.close(); stop.disconnect(); } }); stop.observe($('#view'), { childList: true });
}

/* ------------------------------ 6. Contrats d'API ------------------------------ */
function viewDocs(root) {
  const items = [['OpenAPI 3 — REST', '/rest/openapi.yaml'], ['WSDL — SOAP', '/soap?wsdl'], ['SDL — GraphQL', '/graphql-schema'], ['.proto — gRPC', '/telemetry.proto']];
  root.innerHTML = `<div class="head"><h2>Contrats d'interface</h2></div><div class="grid g2">${items.map(([t], i) => `<div class="card"><h3>${t}</h3><pre class="code" id="doc${i}" style="max-height:420px">chargement…</pre></div>`).join('')}</div>`;
  items.forEach(async ([, p], i) => { try { $('#doc' + i).textContent = await (await api(p)).text(); } catch (e) { $('#doc' + i).textContent = e.message; } });
}

if (session) boot();
