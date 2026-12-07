// Orchestrateur — Processus métier « Prise en charge automatisée d'une alerte médicale à domicile »
//   1. gRPC    : réception de l'alerte critique en temps réel
//   2. SOAP    : vérification dossier patient + couverture CNAM
//   3. REST    : dépêche d'ambulance (critique) / créneau d'urgence (sinon)
//   4. GraphQL : consolidation de la fiche d'intervention sur le tableau de bord
const express = require('express');
const cors = require('cors');
const soap = require('soap');
const { EventEmitter } = require('events');
const { grpc, telemetry } = require('./proto');

const PORT = process.env.PORT || 4005;
const URLS = {
  soap: process.env.SOAP_URL || 'http://localhost:4001/soap',
  rest: process.env.REST_URL || 'http://localhost:4002',
  graphql: process.env.GRAPHQL_URL || 'http://localhost:4003/graphql',
  grpc: process.env.GRPC_TARGET || 'localhost:4004',
};
const MATRICULES = { P001: '10234567', P002: '10345678', P003: '10456789', P004: '10567890', P005: '10678901' };
const SPECIALITE = { CRISE_CARDIAQUE: 'cardiologie', TACHYCARDIE: 'cardiologie', BRADYCARDIE: 'cardiologie', DETRESSE_RESPIRATOIRE: 'pneumologie', HYPOXIE: 'pneumologie' };

const executions = [];
const events = new EventEmitter(); events.setMaxListeners(200);
const seen = new Set();

// ---------- Clients ----------
let soapClient = null;
async function getSoap() {
  if (!soapClient) soapClient = await soap.createClientAsync(`${URLS.soap}?wsdl`);
  return soapClient;
}
async function http(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
const gql = async (query, variables) => {
  const d = await http('POST', URLS.graphql, { query, variables });
  if (d.errors) throw new Error(d.errors[0].message);
  return d.data;
};

// ---------- Moteur de workflow ----------
async function step(exec, name, protocol, fn) {
  const s = { name, protocol, status: 'EN_COURS', startedAt: new Date().toISOString() };
  exec.steps.push(s); events.emit('update', exec);
  const t0 = Date.now();
  try { const out = await fn(); s.status = 'OK'; s.output = out; return out; }
  catch (e) { s.status = 'ERREUR'; s.error = e.message; throw e; }
  finally { s.durationMs = Date.now() - t0; events.emit('update', exec); }
}

async function priseEnChargeAlerte(alert) {
  const exec = { id: `WF-${String(executions.length + 1).padStart(4, '0')}`, workflow: 'priseEnChargeAlerteDomicile', patientId: alert.patientId,
    alert: { id: alert.id, type: alert.type, severity: alert.severity, message: alert.message, timestamp: alert.timestamp }, startedAt: new Date().toISOString(), status: 'EN_COURS', steps: [] };
  executions.unshift(exec); if (executions.length > 50) executions.pop();
  events.emit('update', exec);
  const critical = alert.severity === 'CRITICAL';
  try {
    // 1. gRPC (déjà reçue) — on trace l'étape
    await step(exec, 'Alerte temps réel reçue', 'gRPC', async () => ({ type: alert.type, severite: alert.severity, message: alert.message }));

    // 2. SOAP — droits CNAM pour une intervention urgente
    const cover = await step(exec, 'Vérification dossier & couverture CNAM', 'SOAP', async () => {
      const c = await getSoap();
      const [res] = await c.verifierDroitsCNAMAsync({ idPatient: alert.patientId, matriculeCNAM: MATRICULES[alert.patientId] || '', codeActe: 'URG' });
      return { droitsOuverts: res.droitsOuverts, assure: res.assure, regime: res.regime, tauxRemboursement: res.tauxRemboursement, motif: res.motif };
    });

    // 3. REST — action d'urgence
    const action = await step(exec, critical ? 'Dépêche d\'une ambulance' : 'Réservation d\'un créneau d\'urgence', 'REST', async () => {
      const motif = `${alert.type} : ${alert.message}` + (cover.droitsOuverts ? '' : ' [droits CNAM non ouverts : prise en charge à titre d\'avance]');
      if (critical) {
        const a = await http('POST', `${URLS.rest}/ambulances`, { patientId: alert.patientId, priorite: 'P1', motif });
        return { type: 'AMBULANCE', reference: a.id, detail: `Ambulance en route vers ${a.adresse} — ETA ${a.etaMinutes} min` };
      }
      const r = await http('POST', `${URLS.rest}/appointments/urgence`, { patientId: alert.patientId, motif, specialite: SPECIALITE[alert.type] });
      return { type: 'RDV_URGENCE', reference: r.id, detail: `${r.medecin} — ${r.date} à ${r.heure}` };
    });

    // 4. GraphQL — fiche d'intervention consolidée
    const fiche = await step(exec, 'Consolidation de la fiche d\'intervention', 'GraphQL', async () => {
      const r = alert.reading || {};
      const data = await gql(`mutation($i: FicheInterventionInput!){ creerFicheIntervention(input:$i){ id statut patient{ nom prenom service risque } } }`, { i: {
        patientId: alert.patientId, typeAlerte: alert.type, severite: alert.severity, message: alert.message,
        valeurs: { frequenceCardiaque: r.heartRate || null, spo2: r.spo2 || null, temperature: r.temperature || null,
          tensionSystolique: r.systolic || null, tensionDiastolique: r.diastolic || null, frequenceRespiratoire: r.respRate || null },
        droitsOuverts: !!cover.droitsOuverts, tauxRemboursement: cover.tauxRemboursement, actionType: action.type, actionReference: action.reference, actionDetail: action.detail } });
      return data.creerFicheIntervention;
    });
    exec.status = 'TERMINE'; exec.summary = { ficheId: fiche.id, action: action.type, reference: action.reference, droitsOuverts: cover.droitsOuverts };
  } catch (e) {
    exec.status = 'ECHEC'; exec.error = e.message; console.error(`[orchestrator] ${exec.id} échec : ${e.message}`);
  }
  exec.endedAt = new Date().toISOString(); events.emit('update', exec);
  console.log(`[orchestrator] ${exec.id} ${exec.status} (${alert.type} / ${alert.patientId})`);
}

// ---------- Abonnement gRPC (reconnexion automatique) ----------
function subscribe() {
  const client = new telemetry.Telemetry(URLS.grpc, grpc.credentials.createInsecure());
  const stream = client.SubscribeAlerts({ patientId: '' });
  stream.on('data', (a) => {
    if (seen.has(a.id)) return; seen.add(a.id);
    if (a.severity === 'CRITICAL') priseEnChargeAlerte(a);
    else console.log(`[orchestrator] alerte ${a.severity} ${a.type} (${a.patientId}) journalisée — pas de déclenchement automatique`);
  });
  stream.on('error', (e) => { console.error('[orchestrator] flux gRPC interrompu :', e.message); setTimeout(subscribe, 3000); });
  console.log(`[orchestrator] abonné aux alertes gRPC (${URLS.grpc})`);
}
subscribe();

// ---------- API REST de l'orchestrateur ----------
const app = express();
app.use(cors()); app.use(express.json());
app.get('/health', (_q, r) => r.json({ status: 'UP', service: 'orchestrator' }));
app.get('/executions', (_q, r) => r.json(executions));
app.get('/executions/:id', (q, r) => executions.find((e) => e.id === q.params.id) ? r.json(executions.find((e) => e.id === q.params.id)) : r.status(404).json({ error: 'Exécution introuvable' }));
// Déclenchement manuel (test) à partir d'une alerte fournie
app.post('/executions', (q, r) => {
  const { patientId, type = 'CRISE_CARDIAQUE', severity = 'CRITICAL', message = 'Déclenchement manuel' } = q.body || {};
  if (!patientId) return r.status(400).json({ error: 'patientId requis' });
  priseEnChargeAlerte({ id: `MANUAL-${Date.now()}`, patientId, type, severity, message, timestamp: Date.now() });
  r.status(202).json({ accepted: true });
});
app.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const h = (e) => res.write(`event: execution\ndata: ${JSON.stringify(e)}\n\n`);
  events.on('update', h);
  const ka = setInterval(() => res.write(': ka\n\n'), 20000);
  req.on('close', () => { events.off('update', h); clearInterval(ka); });
});
app.listen(PORT, () => console.log(`[orchestrator] API sur :${PORT}`));
