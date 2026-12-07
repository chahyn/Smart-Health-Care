// Service 4 — Télémétrie Médicale & Alerte Urgence Temps Réel (gRPC)
const { EventEmitter } = require('events');
const { grpc, telemetry } = require('./proto');

const PORT = process.env.PORT || 4004;
const COOLDOWN_MS = parseInt(process.env.ALERT_COOLDOWN_MS || '20000', 10);
const bus = new EventEmitter(); bus.setMaxListeners(100);
const latest = new Map();      // patientId -> dernière mesure
const lastAlertAt = new Map(); // `${patient}:${type}` -> ts (anti-flood)
let alertSeq = 1;

// ---- Règles de détection de seuils critiques ----
function detect(r) {
  const out = [];
  const add = (type, severity, message) => out.push({ type, severity, message });
  if (r.fallDetected) add('CHUTE', 'CRITICAL', 'Chute détectée par le capteur (accéléromètre)');
  if (r.heartRate > 0) {
    if (r.heartRate >= 180 || r.heartRate <= 30) add('CRISE_CARDIAQUE', 'CRITICAL', `Rythme cardiaque critique : ${r.heartRate} bpm (suspicion de crise cardiaque)`);
    else if (r.heartRate > 120) add('TACHYCARDIE', 'WARNING', `Tachycardie : ${r.heartRate} bpm`);
    else if (r.heartRate < 45) add('BRADYCARDIE', 'WARNING', `Bradycardie : ${r.heartRate} bpm`);
  }
  if (r.spo2 > 0) {
    if (r.spo2 < 88) add('DETRESSE_RESPIRATOIRE', 'CRITICAL', `Saturation en oxygène critique : ${r.spo2} %`);
    else if (r.spo2 < 92) add('HYPOXIE', 'WARNING', `Hypoxie : SpO2 ${r.spo2} %`);
  }
  if (r.respRate > 0 && (r.respRate > 30 || r.respRate < 8) && !out.some((a) => a.type === 'DETRESSE_RESPIRATOIRE'))
    add('DETRESSE_RESPIRATOIRE', 'CRITICAL', `Fréquence respiratoire anormale : ${r.respRate} /min`);
  if (r.temperature >= 39.5) add('FIEVRE_ELEVEE', 'WARNING', `Fièvre élevée : ${r.temperature.toFixed(1)} °C`);
  return out;
}

function ingest(reading) {
  const r = { ...reading, timestamp: reading.timestamp || Date.now() };
  latest.set(r.patientId, r);
  bus.emit('reading', r);
  const alerts = [];
  for (const d of detect(r)) {
    const key = `${r.patientId}:${d.type}`;
    if (Date.now() - (lastAlertAt.get(key) || 0) < COOLDOWN_MS) continue;
    lastAlertAt.set(key, Date.now());
    const alert = { id: `ALT-${Date.now().toString(36)}-${alertSeq++}`, patientId: r.patientId, type: d.type, severity: d.severity,
      message: d.message, timestamp: Date.now(), reading: r };
    alerts.push(alert);
    bus.emit('alert', alert);
    console.log(`[grpc] ALERTE ${d.severity} ${d.type} patient=${r.patientId} — ${d.message}`);
  }
  return alerts;
}

const impl = {
  // Bidirectionnel : capteurs -> centrale, alertes en retour
  StreamReadings(call) {
    call.on('data', (reading) => ingest(reading).forEach((a) => call.write(a)));
    call.on('end', () => call.end());
    call.on('error', () => {});
  },
  SubscribeAlerts(call) {
    const pid = call.request.patientId;
    const h = (a) => { if (!pid || a.patientId === pid) call.write(a); };
    bus.on('alert', h); call.on('cancelled', () => bus.off('alert', h)); call.on('close', () => bus.off('alert', h));
  },
  SubscribeReadings(call) {
    const pid = call.request.patientId;
    const h = (r) => { if (!pid || r.patientId === pid) call.write(r); };
    bus.on('reading', h); call.on('cancelled', () => bus.off('reading', h)); call.on('close', () => bus.off('reading', h));
  },
  GetLatestReading(call, cb) {
    const r = latest.get(call.request.patientId);
    if (!r) return cb({ code: grpc.status.NOT_FOUND, message: `Aucune mesure pour ${call.request.patientId}` });
    cb(null, r);
  },
  InjectReading(call, cb) {
    if (!call.request.patientId) return cb({ code: grpc.status.INVALID_ARGUMENT, message: 'patientId requis' });
    const alerts = ingest(call.request);
    cb(null, { accepted: true, alertsRaised: alerts.length });
  },
};

const server = new grpc.Server();
server.addService(telemetry.Telemetry.service, impl);
server.bindAsync(`0.0.0.0:${PORT}`, grpc.ServerCredentials.createInsecure(), (e) => {
  if (e) throw e;
  console.log(`[grpc] Télémétrie en écoute sur :${PORT}`);
});
