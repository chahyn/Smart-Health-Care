// API Gateway — point d'entrée unique : authentification JWT, RBAC, rate-limiting, routage, pont gRPC -> HTTP/SSE
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { grpc, telemetry } = require('./proto');

const PORT = process.env.PORT || 8080;
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const T = {
  soap: process.env.SOAP_URL || 'http://localhost:4001',
  rest: process.env.REST_URL || 'http://localhost:4002',
  graphql: process.env.GRAPHQL_URL || 'http://localhost:4003',
  orchestrator: process.env.ORCHESTRATOR_URL || 'http://localhost:4005',
  grpc: process.env.GRPC_TARGET || 'localhost:4004',
};
const USERS = {
  admin:     { password: 'admin123',   role: 'admin',   name: 'Administrateur' },
  drhaddad:  { password: 'medecin123', role: 'medecin', name: 'Dr. Karim Haddad' },
  ahmed:     { password: 'patient123', role: 'patient', name: 'Ahmed Ben Salah', patientId: 'P001' },
};
// RBAC : quels rôles peuvent accéder à quel service
const ACCESS = { soap: ['admin', 'medecin'], rest: ['admin', 'medecin', 'patient'], graphql: ['admin', 'medecin'],
  orchestrator: ['admin', 'medecin'], telemetry: ['admin', 'medecin'] };

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use((req, res, next) => { const t0 = Date.now(); res.on('finish', () => console.log(`[gateway] ${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode} (${Date.now() - t0} ms)`)); next(); });
app.use('/api', rateLimit({ windowMs: 60000, limit: 600, standardHeaders: true, legacyHeaders: false }));

// ---- Auth ----
app.post('/api/auth/login', express.json(), (req, res) => {
  const { username, password } = req.body || {};
  const u = USERS[username];
  if (!u || u.password !== password) return res.status(401).json({ error: 'Identifiants invalides' });
  const user = { username, role: u.role, name: u.name, patientId: u.patientId };
  res.json({ token: jwt.sign(user, SECRET, { expiresIn: '8h' }), user });
});
const auth = (service) => (req, res, next) => {
  const h = req.headers.authorization; const token = h?.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  try { req.user = jwt.verify(token, SECRET); } catch { return res.status(401).json({ error: 'Authentification requise' }); }
  if (!ACCESS[service].includes(req.user.role)) return res.status(403).json({ error: `Rôle « ${req.user.role} » non autorisé pour ${service}` });
  next();
};
// Un patient ne peut accéder qu'à son propre dossier côté REST
const patientScope = (req, res, next) => {
  if (req.user.role !== 'patient') return next();
  const m = req.originalUrl.match(/\/patients\/([A-Z0-9]+)/); const q = req.query.patientId;
  if ((m && m[1] !== req.user.patientId) || (q && q !== req.user.patientId)) return res.status(403).json({ error: 'Accès limité à votre propre dossier' });
  if (/\/(ambulances)/.test(req.originalUrl)) return res.status(403).json({ error: 'Opération réservée au personnel' });
  next();
};

// ---- Proxies (aucun body-parser avant : les flux SOAP/GraphQL/REST sont relayés tels quels) ----
const proxy = (prefix, target, rewrite) => createProxyMiddleware({ pathFilter: prefix, target, changeOrigin: true, pathRewrite: { [`^${prefix}`]: rewrite },
  on: { error: (e, _req, res) => { if (res.writeHead) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Service indisponible', detail: e.message })); } } } });
app.use('/api/soap', auth('soap'));         app.use(proxy('/api/soap', T.soap, '/soap'));
app.use('/api/rest', auth('rest'), patientScope); app.use(proxy('/api/rest', T.rest, ''));
app.use('/api/graphql', auth('graphql'));   app.use(proxy('/api/graphql', T.graphql, '/graphql'));
app.use('/api/orchestrator', auth('orchestrator')); app.use(proxy('/api/orchestrator', T.orchestrator, ''));

// ---- Pont gRPC -> HTTP / SSE (les navigateurs ne parlent pas gRPC natif) ----
const grpcClient = new telemetry.Telemetry(T.grpc, grpc.credentials.createInsecure());
const sseClients = new Set();
const fan = (event, data) => { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of sseClients) c.write(msg); };
function openStreams() {
  const retry = (e) => { console.error('[gateway] flux gRPC interrompu :', e.message); setTimeout(openStreams, 3000); };
  const r = grpcClient.SubscribeReadings({ patientId: '' }); r.on('data', (x) => fan('reading', x)); r.on('error', retry);
  const a = grpcClient.SubscribeAlerts({ patientId: '' });   a.on('data', (x) => fan('alert', x));   a.on('error', () => {});
}
openStreams();
app.get('/api/telemetry/stream', auth('telemetry'), (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); sseClients.add(res); res.write('event: hello\ndata: {}\n\n');
  const ka = setInterval(() => res.write(': ka\n\n'), 20000);
  req.on('close', () => { sseClients.delete(res); clearInterval(ka); });
});
app.get('/api/telemetry/latest/:patientId', auth('telemetry'), (req, res) =>
  grpcClient.GetLatestReading({ patientId: req.params.patientId }, (e, r) => e ? res.status(e.code === grpc.status.NOT_FOUND ? 404 : 502).json({ error: e.details || e.message }) : res.json(r)));
const SCENARIOS = {
  crise_cardiaque:       { heartRate: 192, spo2: 93, respRate: 22 },
  detresse_respiratoire: { heartRate: 118, spo2: 82, respRate: 34 },
  chute:                 { fallDetected: true },
  fievre:                { heartRate: 105, temperature: 40.1 },
};
app.post('/api/telemetry/inject', auth('telemetry'), express.json(), (req, res) => {
  const { patientId, scenario } = req.body || {};
  if (!patientId || !SCENARIOS[scenario]) return res.status(400).json({ error: 'patientId et scenario (' + Object.keys(SCENARIOS).join(', ') + ') requis' });
  const base = { patientId, sensorId: 'SIMULATION-WEB', timestamp: Date.now(), heartRate: 80, spo2: 96, temperature: 36.8, respRate: 16, systolic: 125, diastolic: 80, fallDetected: false };
  grpcClient.InjectReading({ ...base, ...SCENARIOS[scenario] }, (e, r) => e ? res.status(502).json({ error: e.message }) : res.json(r));
});

// ---- Santé agrégée ----
app.get('/api/health', async (_q, res) => {
  const chk = async (n, u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(1500) }); return [n, r.ok ? 'UP' : 'DOWN']; } catch { return [n, 'DOWN']; } };
  const r = Object.fromEntries(await Promise.all([chk('soap', `${T.soap}/health`), chk('rest', `${T.rest}/health`), chk('graphql', `${T.graphql}/health`), chk('orchestrator', `${T.orchestrator}/health`)]));
  r.grpc = await new Promise((ok) => grpcClient.GetLatestReading({ patientId: '_' }, (e) => ok(e && e.code === grpc.status.UNAVAILABLE ? 'DOWN' : 'UP')));
  res.json({ gateway: 'UP', ...r });
});
// ---- Documentation technique centralisée ----
app.get('/api/docs', (_q, r) => r.json({ openapi: '/api/rest/openapi.yaml', wsdl: '/api/soap?wsdl', graphqlSDL: '/api/graphql-schema', proto: '/api/telemetry.proto' }));
app.get('/api/graphql-schema', async (_q, res) => { try { const r = await fetch(`${T.graphql}/schema.graphql`); res.type('text/plain').send(await r.text()); } catch { res.status(502).end(); } });
app.get('/api/telemetry.proto', (_q, res) => { const p = process.env.PROTO_PATH || path.join(__dirname, '../../../proto/telemetry.proto'); res.type('text/plain').send(fs.readFileSync(p, 'utf8')); });

// ---- Client web (mode local ; en Docker il est servi par le conteneur nginx « web ») ----
if (process.env.WEB_DIR && fs.existsSync(process.env.WEB_DIR)) app.use(express.static(process.env.WEB_DIR));
app.listen(PORT, () => console.log(`[gateway] API Gateway sur :${PORT}`));
