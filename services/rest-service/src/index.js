// Service 2 — Portail Patient & Prise de Rendez-vous (REST / CRUD)
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 4002;
const app = express();
app.use(cors());
app.use(express.json());

// ---------------- Données de démonstration ----------------
const patients = {
  P001: { id: 'P001', nom: 'Ben Salah', prenom: 'Ahmed',  dateNaissance: '1958-04-12', telephone: '+216 98 111 222', email: 'ahmed.bensalah@mail.tn', adresse: '12 Rue de Carthage, Tunis', matriculeCNAM: '10234567' },
  P002: { id: 'P002', nom: 'Trabelsi',  prenom: 'Fatma',  dateNaissance: '1985-09-30', telephone: '+216 97 222 333', email: 'fatma.trabelsi@mail.tn', adresse: '5 Avenue Habib Bourguiba, Ariana', matriculeCNAM: '10345678' },
  P003: { id: 'P003', nom: 'Gharbi',    prenom: 'Mohamed',dateNaissance: '1950-01-22', telephone: '+216 96 333 444', email: 'm.gharbi@mail.tn',      adresse: '27 Rue de la Liberté, La Marsa', matriculeCNAM: '10456789' },
  P004: { id: 'P004', nom: 'Mansouri',  prenom: 'Leila',  dateNaissance: '1991-06-18', telephone: '+216 95 444 555', email: 'leila.mansouri@mail.tn', adresse: '8 Rue Ibn Khaldoun, Sousse', matriculeCNAM: '10567890' },
  P005: { id: 'P005', nom: 'Jebali',    prenom: 'Sami',   dateNaissance: '1945-11-05', telephone: '+216 94 555 666', email: 'sami.jebali@mail.tn',   adresse: '3 Rue de Marseille, Bizerte', matriculeCNAM: '10678901' },
};
const medecins = [
  { id: 'M01', nom: 'Dr. Karim Haddad',  specialite: 'cardiologie' },
  { id: 'M02', nom: 'Dr. Nadia Ben Amor', specialite: 'pneumologie' },
  { id: 'M03', nom: 'Dr. Walid Chebbi',  specialite: 'médecine générale' },
  { id: 'M04', nom: 'Dr. Sonia Mejri',   specialite: 'endocrinologie' },
];
const prescriptions = {
  P001: [{ id: 'RX-1001', date: '2026-09-12', medecin: 'Dr. Karim Haddad', medicaments: [{ nom: 'Bisoprolol', dosage: '5 mg', posologie: '1 cp le matin' }, { nom: 'Furosémide', dosage: '40 mg', posologie: '1 cp / jour' }] }],
  P002: [{ id: 'RX-1002', date: '2026-10-02', medecin: 'Dr. Nadia Ben Amor', medicaments: [{ nom: 'Salbutamol', dosage: '100 µg', posologie: '2 bouffées si crise' }, { nom: 'Budésonide', dosage: '200 µg', posologie: '2 fois / jour' }] }],
  P003: [{ id: 'RX-1003', date: '2026-10-20', medecin: 'Dr. Karim Haddad', medicaments: [{ nom: 'Amiodarone', dosage: '200 mg', posologie: '1 cp / jour' }, { nom: 'Apixaban', dosage: '5 mg', posologie: '2 fois / jour' }] }],
  P004: [{ id: 'RX-1004', date: '2026-09-30', medecin: 'Dr. Sonia Mejri', medicaments: [{ nom: 'Metformine', dosage: '850 mg', posologie: '2 fois / jour aux repas' }] }],
  P005: [{ id: 'RX-1005', date: '2026-01-09', medecin: 'Dr. Walid Chebbi', medicaments: [{ nom: 'Paracétamol', dosage: '1 g', posologie: 'si douleur, max 3 / jour' }] }],
};
const appointments = new Map();
const ambulances = new Map();
let seqRdv = 1, seqAmb = 1;

// ---------------- Créneaux (générés dynamiquement : J+1 à J+3, 09h–12h30) ----------------
const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function allSlots() {
  const out = [];
  for (let off = 1; off <= 3; off++) {
    const d = new Date(); d.setDate(d.getDate() + off);
    for (const m of medecins) for (let h = 9; h < 13; h++) for (const mn of [0, 30]) {
      if (h === 12 && mn === 30) continue;
      const date = dayStr(d); const heure = `${pad(h)}:${pad(mn)}`;
      out.push({ id: `${m.id}-${date}-${heure}`, medecinId: m.id, medecin: m.nom, specialite: m.specialite, date, heure });
    }
  }
  return out;
}
const taken = (slotId) => [...appointments.values()].some((a) => a.slotId === slotId && a.statut !== 'ANNULE');
const nowIso = () => new Date().toISOString();
const err = (res, code, message) => res.status(code).json({ error: message });

// ---------------- Routes ----------------
app.get('/health', (_q, r) => r.json({ status: 'UP', service: 'rest-service' }));
app.get('/openapi.yaml', (_q, r) => r.type('text/yaml').send(fs.readFileSync(path.join(__dirname, '../openapi.yaml'), 'utf8')));

app.get('/medecins', (_q, r) => r.json(medecins));

app.get('/slots', (req, res) => {
  const { medecinId, date, specialite } = req.query;
  res.json(allSlots().filter((s) => !taken(s.id)
    && (!medecinId || s.medecinId === medecinId) && (!date || s.date === date)
    && (!specialite || s.specialite.toLowerCase().includes(String(specialite).toLowerCase()))));
});

// --- Rendez-vous (CRUD) ---
app.get('/appointments', (req, res) => {
  const { patientId, statut } = req.query;
  res.json([...appointments.values()].filter((a) => (!patientId || a.patientId === patientId) && (!statut || a.statut === statut))
    .sort((a, b) => (a.date + a.heure).localeCompare(b.date + b.heure)));
});
app.get('/appointments/:id', (req, res) => appointments.has(req.params.id) ? res.json(appointments.get(req.params.id)) : err(res, 404, 'Rendez-vous introuvable'));

app.post('/appointments', (req, res) => {
  const { patientId, slotId, motif } = req.body || {};
  if (!patientId || !slotId) return err(res, 400, 'patientId et slotId sont obligatoires');
  if (!patients[patientId]) return err(res, 404, 'Patient introuvable');
  const slot = allSlots().find((s) => s.id === slotId);
  if (!slot) return err(res, 404, 'Créneau inexistant');
  if (taken(slotId)) return err(res, 409, 'Créneau déjà réservé');
  const a = { id: `RDV-${String(seqRdv++).padStart(4, '0')}`, patientId, slotId, medecinId: slot.medecinId, medecin: slot.medecin,
    date: slot.date, heure: slot.heure, motif: motif || 'Consultation', urgent: false, statut: 'CONFIRME', creeLe: nowIso() };
  appointments.set(a.id, a);
  res.status(201).location(`/appointments/${a.id}`).json(a);
});

// Réservation automatique d'un créneau d'urgence (utilisé par l'orchestrateur)
app.post('/appointments/urgence', (req, res) => {
  const { patientId, motif, specialite } = req.body || {};
  if (!patients[patientId]) return err(res, 404, 'Patient introuvable');
  const slots = allSlots().filter((s) => !taken(s.id) && (!specialite || s.specialite.includes(specialite)));
  const slot = slots[0] || allSlots().find((s) => !taken(s.id));
  if (!slot) return err(res, 409, 'Aucun créneau disponible');
  const a = { id: `RDV-${String(seqRdv++).padStart(4, '0')}`, patientId, slotId: slot.id, medecinId: slot.medecinId, medecin: slot.medecin,
    date: slot.date, heure: slot.heure, motif: motif || 'Consultation d\'urgence', urgent: true, statut: 'CONFIRME', creeLe: nowIso() };
  appointments.set(a.id, a);
  res.status(201).location(`/appointments/${a.id}`).json(a);
});

app.put('/appointments/:id', (req, res) => {
  const a = appointments.get(req.params.id);
  if (!a) return err(res, 404, 'Rendez-vous introuvable');
  if (a.statut === 'ANNULE') return err(res, 409, 'Rendez-vous annulé : modification impossible');
  const { slotId, motif } = req.body || {};
  if (slotId && slotId !== a.slotId) {
    const slot = allSlots().find((s) => s.id === slotId);
    if (!slot) return err(res, 404, 'Créneau inexistant');
    if (taken(slotId)) return err(res, 409, 'Créneau déjà réservé');
    Object.assign(a, { slotId, medecinId: slot.medecinId, medecin: slot.medecin, date: slot.date, heure: slot.heure });
  }
  if (motif) a.motif = motif;
  a.modifieLe = nowIso();
  res.json(a);
});
app.delete('/appointments/:id', (req, res) => {
  const a = appointments.get(req.params.id);
  if (!a) return err(res, 404, 'Rendez-vous introuvable');
  a.statut = 'ANNULE'; a.modifieLe = nowIso();
  res.status(204).end();
});

// --- Profil patient & prescriptions ---
app.get('/patients/:id', (req, res) => patients[req.params.id] ? res.json(patients[req.params.id]) : err(res, 404, 'Patient introuvable'));
app.put('/patients/:id', (req, res) => {
  const p = patients[req.params.id];
  if (!p) return err(res, 404, 'Patient introuvable');
  for (const k of ['telephone', 'email', 'adresse']) if (typeof req.body?.[k] === 'string' && req.body[k].trim()) p[k] = req.body[k].trim();
  res.json(p);
});
app.get('/patients/:id/prescriptions', (req, res) => patients[req.params.id] ? res.json(prescriptions[req.params.id] || []) : err(res, 404, 'Patient introuvable'));

// --- Dépêche d'ambulance (utilisé par l'orchestrateur en cas d'alerte critique) ---
app.post('/ambulances', (req, res) => {
  const { patientId, priorite, motif } = req.body || {};
  const p = patients[patientId];
  if (!p) return err(res, 404, 'Patient introuvable');
  const amb = { id: `AMB-${String(seqAmb++).padStart(4, '0')}`, patientId, adresse: p.adresse, telephone: p.telephone,
    priorite: priorite || 'P1', motif: motif || 'Urgence médicale', statut: 'DEPECHEE', etaMinutes: 8 + Math.floor(Math.random() * 10), creeLe: nowIso() };
  ambulances.set(amb.id, amb);
  res.status(201).location(`/ambulances/${amb.id}`).json(amb);
});
app.get('/ambulances', (_q, r) => r.json([...ambulances.values()].reverse()));

app.listen(PORT, () => console.log(`[rest] Portail patient sur :${PORT}`));
