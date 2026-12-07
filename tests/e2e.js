// Test de bout en bout via l'API Gateway. Usage : node tests/e2e.js [http://localhost:8080]
const BASE = process.argv[2] || 'http://localhost:8080';
let ok = 0, ko = 0;
const check = (name, cond, extra = '') => { cond ? ok++ : ko++; console.log(`${cond ? '  ✔' : '  ✘'} ${name}${cond ? '' : ' — ' + extra}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  console.log('Auth & RBAC');
  const login = async (u, p) => (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) }));
  check('mauvais mot de passe → 401', (await login('admin', 'x')).status === 401);
  const med = (await (await login('drhaddad', 'medecin123')).json()).token;
  const pat = (await (await login('ahmed', 'patient123')).json()).token;
  const H = (t, extra = {}) => ({ Authorization: `Bearer ${t}`, ...extra });
  check('sans jeton → 401', (await fetch(`${BASE}/api/rest/medecins`)).status === 401);
  check('patient → GraphQL interdit (403)', (await fetch(`${BASE}/api/graphql`, { method: 'POST', headers: H(pat, { 'Content-Type': 'application/json' }), body: '{"query":"{services}"}' })).status === 403);
  check('patient → dossier d\'un autre patient interdit (403)', (await fetch(`${BASE}/api/rest/patients/P002`, { headers: H(pat) })).status === 403);
  check('patient → son propre profil (200)', (await fetch(`${BASE}/api/rest/patients/P001`, { headers: H(pat) })).status === 200);

  console.log('REST — rendez-vous');
  const slots = await (await fetch(`${BASE}/api/rest/slots?specialite=cardio`, { headers: H(med) })).json();
  check('créneaux disponibles', slots.length > 0);
  const post = (slotId, pid = 'P004') => fetch(`${BASE}/api/rest/appointments`, { method: 'POST', headers: H(med, { 'Content-Type': 'application/json' }), body: JSON.stringify({ patientId: pid, slotId, motif: 'Test e2e' }) });
  const r1 = await post(slots[5].id); const appt = await r1.json();
  check('création RDV → 201', r1.status === 201, r1.status);
  check('double réservation → 409', (await post(slots[5].id, 'P002')).status === 409);
  const put = await fetch(`${BASE}/api/rest/appointments/${appt.id}`, { method: 'PUT', headers: H(med, { 'Content-Type': 'application/json' }), body: JSON.stringify({ slotId: slots[6].id }) });
  check('modification RDV → 200', put.status === 200);
  check('annulation RDV → 204', (await fetch(`${BASE}/api/rest/appointments/${appt.id}`, { method: 'DELETE', headers: H(med) })).status === 204);

  console.log('SOAP — assurance');
  const soap = (op, body) => fetch(`${BASE}/api/soap`, { method: 'POST', headers: H(med, { 'Content-Type': 'text/xml' }),
    body: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:d="http://smarthealth.tn/dossier-patient"><soap:Body><d:${op}Request>${body}</d:${op}Request></soap:Body></soap:Envelope>` }).then((r) => r.text());
  check('WSDL exposé', (await (await fetch(`${BASE}/api/soap?wsdl`, { headers: H(med) })).text()).includes('DossierPatientService'));
  check('verifierDroitsCNAM P001 → droits ouverts', (await soap('verifierDroitsCNAM', '<d:idPatient>P001</d:idPatient><d:matriculeCNAM>10234567</d:matriculeCNAM><d:codeActe>CS</d:codeActe>')).includes('<droitsOuverts>true'));
  check('verifierDroitsCNAM P005 → droits expirés', (await soap('verifierDroitsCNAM', '<d:idPatient>P005</d:idPatient><d:matriculeCNAM>10678901</d:matriculeCNAM><d:codeActe>C</d:codeActe>')).includes('<droitsOuverts>false'));
  check('emettreFeuilleDeSoins → certifiée', (await soap('emettreFeuilleDeSoins', '<d:idPatient>P001</d:idPatient><d:codeActe>CS</d:codeActe><d:dateActe>2026-11-23</d:dateActe><d:medecin>Dr. Test</d:medecin>')).includes('CERTIFIEE'));
  check('consulterHistorique → actes', (await soap('consulterHistorique', '<d:idPatient>P001</d:idPatient>')).includes('<acte>'));
  check('patient inconnu → SOAP Fault', (await soap('consulterHistorique', '<d:idPatient>PXXX</d:idPatient>')).includes('Fault'));

  console.log('GraphQL — tableau de bord');
  const gql = async (query, variables) => (await (await fetch(`${BASE}/api/graphql`, { method: 'POST', headers: H(med, { 'Content-Type': 'application/json' }), body: JSON.stringify({ query, variables }) })).json());
  const g = await gql('{ patients(service:"Cardiologie"){ id constantesVitales(last:1){spo2} traitementEnCours{nom} historiqueSoins(limit:1){total} } }');
  check('dossier consolidé en une requête', g.data?.patients?.length >= 2 && g.data.patients[0].traitementEnCours.length > 0, JSON.stringify(g));
  const g2 = await gql('{ patients(risque: CRITIQUE){ id } }');
  check('filtre par niveau de risque', Array.isArray(g2.data?.patients));

  console.log('gRPC → workflow orchestré');
  const before = (await (await fetch(`${BASE}/api/orchestrator/executions`, { headers: H(med) })).json()).length;
  const inj = await (await fetch(`${BASE}/api/telemetry/inject`, { method: 'POST', headers: H(med, { 'Content-Type': 'application/json' }), body: JSON.stringify({ patientId: 'P004', scenario: 'crise_cardiaque' }) })).json();
  check('InjectReading (gRPC) → alerte levée', inj.alertsRaised >= 1, JSON.stringify(inj));
  let exec; for (let i = 0; i < 20 && !exec; i++) { await wait(250); const l = await (await fetch(`${BASE}/api/orchestrator/executions`, { headers: H(med) })).json(); if (l.length > before && l[0].status !== 'EN_COURS') exec = l[0]; }
  check('workflow terminé', exec?.status === 'TERMINE', JSON.stringify(exec?.error));
  check('4 étapes gRPC/SOAP/REST/GraphQL', exec?.steps.map((s) => s.protocol).join() === 'gRPC,SOAP,REST,GraphQL', exec?.steps.map((s) => s.protocol).join());
  const f = await gql(`{ fichesIntervention(limit:1){ id actionType patient{ id } } }`);
  check('fiche d\'intervention visible via GraphQL', f.data?.fichesIntervention?.[0]?.id === exec?.summary?.ficheId, JSON.stringify(f));
  const latest = await fetch(`${BASE}/api/telemetry/latest/P001`, { headers: H(med) });
  check('GetLatestReading (gRPC)', [200, 404].includes(latest.status));

  console.log(`\n${ok} réussis, ${ko} échoués`); process.exit(ko ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
