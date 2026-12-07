// Capteurs IoT virtuels : un simple script qui diffuse des mesures biométriques en streaming gRPC.
const { grpc, telemetry } = require('./proto');
const TARGET = process.env.GRPC_TARGET || 'localhost:4004';
const INTERVAL = parseInt(process.env.SENSOR_INTERVAL_MS || '2000', 10);
const ANOMALY_EVERY_S = parseInt(process.env.ANOMALY_EVERY_S || '0', 10); // 0 = aucune anomalie spontanée

const profiles = {
  P001: { hr: 78, spo2: 96, t: 36.8, rr: 16, sys: 135, dia: 85 }, P002: { hr: 84, spo2: 95, t: 36.7, rr: 18, sys: 120, dia: 78 },
  P003: { hr: 88, spo2: 94, t: 36.6, rr: 17, sys: 142, dia: 90 }, P004: { hr: 72, spo2: 98, t: 36.6, rr: 15, sys: 118, dia: 76 },
  P005: { hr: 70, spo2: 95, t: 36.5, rr: 16, sys: 128, dia: 80 },
};
const j = (v, s) => Math.round(v + (Math.random() - 0.5) * 2 * s);
let anomaly = null; // { pid, until, kind }

function reading(pid) {
  const p = profiles[pid];
  const r = { patientId: pid, sensorId: `IOT-${pid}`, timestamp: Date.now(), heartRate: j(p.hr, 4), spo2: Math.min(100, j(p.spo2, 1)),
    temperature: Math.round((p.t + (Math.random() - 0.5) * 0.3) * 10) / 10, respRate: j(p.rr, 1), systolic: j(p.sys, 5), diastolic: j(p.dia, 3), fallDetected: false };
  if (anomaly && anomaly.pid === pid && Date.now() < anomaly.until) {
    if (anomaly.kind === 'cardiaque') r.heartRate = j(190, 5);
    if (anomaly.kind === 'respiratoire') { r.spo2 = j(84, 2); r.respRate = j(32, 2); }
    if (anomaly.kind === 'chute') r.fallDetected = true;
  }
  return r;
}

function connect() {
  const client = new telemetry.Telemetry(TARGET, grpc.credentials.createInsecure());
  const stream = client.StreamReadings();
  stream.on('data', (a) => console.log(`[capteur] <- alerte reçue : ${a.severity} ${a.type} (${a.patientId})`));
  stream.on('error', (e) => { console.error('[capteur] connexion perdue :', e.message); clearInterval(timer); setTimeout(connect, 3000); });
  const timer = setInterval(() => { for (const pid of Object.keys(profiles)) stream.write(reading(pid)); }, INTERVAL);
  console.log(`[capteur] streaming vers ${TARGET} toutes les ${INTERVAL} ms`);
}
connect();

if (ANOMALY_EVERY_S > 0) setInterval(() => {
  const pid = Object.keys(profiles)[Math.floor(Math.random() * 5)];
  const kind = ['cardiaque', 'respiratoire', 'chute'][Math.floor(Math.random() * 3)];
  anomaly = { pid, kind, until: Date.now() + 5000 };
  console.log(`[capteur] anomalie simulée : ${kind} sur ${pid}`);
}, ANOMALY_EVERY_S * 1000);
