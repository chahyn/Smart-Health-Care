// Service 3 — Tableau de Bord Médical & Consolidation de Santé (GraphQL)
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { buildSchema } = require('graphql');
const { createHandler } = require('graphql-http/lib/use/express');

const PORT = process.env.PORT || 4003;
const sdl = fs.readFileSync(path.join(__dirname, '../schema.graphql'), 'utf8');
const schema = buildSchema(sdl);

// ---------------- Données de démonstration ----------------
const base = [
  { id: 'P001', nom: 'Ben Salah', prenom: 'Ahmed',  age: 68, sexe: 'M', service: 'Cardiologie',   pathologie: 'Insuffisance cardiaque', risque: 'ELEVE',    telephone: '+216 98 111 222', hr: 78, spo2: 96, temp: 36.8, sys: 135, dia: 85, rr: 16,
    ttt: [['Bisoprolol', '5 mg', '1 cp le matin'], ['Furosémide', '40 mg', '1 cp / jour']] },
  { id: 'P002', nom: 'Trabelsi', prenom: 'Fatma',   age: 41, sexe: 'F', service: 'Pneumologie',   pathologie: 'Asthme sévère',          risque: 'MOYEN',    telephone: '+216 97 222 333', hr: 84, spo2: 95, temp: 36.7, sys: 120, dia: 78, rr: 18,
    ttt: [['Salbutamol', '100 µg', '2 bouffées si crise'], ['Budésonide', '200 µg', '2 fois / jour']] },
  { id: 'P003', nom: 'Gharbi',   prenom: 'Mohamed', age: 76, sexe: 'M', service: 'Cardiologie',   pathologie: 'Arythmie (FA)',          risque: 'CRITIQUE', telephone: '+216 96 333 444', hr: 88, spo2: 94, temp: 36.6, sys: 142, dia: 90, rr: 17,
    ttt: [['Amiodarone', '200 mg', '1 cp / jour'], ['Apixaban', '5 mg', '2 fois / jour']] },
  { id: 'P004', nom: 'Mansouri', prenom: 'Leila',   age: 35, sexe: 'F', service: 'Endocrinologie', pathologie: 'Diabète type 2',        risque: 'FAIBLE',   telephone: '+216 95 444 555', hr: 72, spo2: 98, temp: 36.6, sys: 118, dia: 76, rr: 15,
    ttt: [['Metformine', '850 mg', '2 fois / jour aux repas']] },
  { id: 'P005', nom: 'Jebali',   prenom: 'Sami',    age: 81, sexe: 'M', service: 'Gériatrie',     pathologie: 'Risque de chute',        risque: 'ELEVE',    telephone: '+216 94 555 666', hr: 70, spo2: 95, temp: 36.5, sys: 128, dia: 80, rr: 16,
    ttt: [['Paracétamol', '1 g', 'si douleur, max 3 / jour']] },
];
const rnd = (c, s) => Math.round(c + (Math.random() - 0.5) * 2 * s);
const iso = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString();
let seqAlerte = 1, seqFiche = 1;

const patients = new Map(base.map((b) => [b.id, {
  id: b.id, nom: b.nom, prenom: b.prenom, age: b.age, sexe: b.sexe, service: b.service, pathologie: b.pathologie, risque: b.risque, telephone: b.telephone,
  _constantes: Array.from({ length: 10 }, (_, i) => ({ horodatage: iso(i * 15), frequenceCardiaque: rnd(b.hr, 5), spo2: Math.min(100, rnd(b.spo2, 1)),
    temperature: Math.round((b.temp + (Math.random() - 0.5) * 0.4) * 10) / 10, tensionSystolique: rnd(b.sys, 6), tensionDiastolique: rnd(b.dia, 4), frequenceRespiratoire: rnd(b.rr, 1) })),
  _alertes: [],
  _traitement: b.ttt.map(([nom, dosage, frequence]) => ({ nom, dosage, frequence })),
  _historique: [
    ['2026-10-20', 'Consultation', 'Consultation de suivi', 'Dr. Karim Haddad'], ['2026-09-12', 'Examen', 'Bilan biologique complet', 'Laboratoire central'],
    ['2026-08-03', 'Imagerie', 'Radiographie / échographie de contrôle', 'Dr. Walid Chebbi'], ['2026-06-19', 'Consultation', 'Renouvellement d\'ordonnance', 'Dr. Walid Chebbi'],
    ['2026-04-02', 'Hospitalisation', 'Hospitalisation de jour (surveillance)', 'Service ' + b.service], ['2026-02-14', 'Examen', 'ECG de repos', 'Dr. Karim Haddad'],
    ['2025-12-01', 'Consultation', 'Consultation spécialisée', 'Dr. Karim Haddad'],
  ].map(([date, type, description, praticien]) => ({ date, type, description, praticien })),
}]));
patients.get('P003')._alertes.push({ id: `AL-${seqAlerte++}`, type: 'TACHYCARDIE', severite: 'WARNING', message: 'FC > 120 bpm pendant 3 minutes', horodatage: iso(190), traitee: true });
patients.get('P002')._alertes.push({ id: `AL-${seqAlerte++}`, type: 'HYPOXIE', severite: 'WARNING', message: 'SpO2 91 % après effort', horodatage: iso(95), traitee: false });
const fiches = [];

// ---------------- Résolveurs ----------------
const wrap = (p) => !p ? null : {
  id: p.id, nom: p.nom, prenom: p.prenom, age: p.age, sexe: p.sexe, service: p.service, pathologie: p.pathologie, risque: p.risque, telephone: p.telephone,
  constantesVitales: ({ last }) => p._constantes.slice(0, last),
  alertes: ({ last, severite }) => p._alertes.filter((a) => !severite || a.severite === severite).slice(0, last),
  traitementEnCours: p._traitement,
  historiqueSoins: ({ limit, offset, type }) => {
    const all = p._historique.filter((h) => !type || h.type.toLowerCase() === type.toLowerCase());
    return { total: all.length, items: all.slice(offset, offset + limit) };
  },
  fichesIntervention: () => fiches.filter((f) => f._pid === p.id).map(wrapFiche),
};
const wrapFiche = (f) => ({ ...f, patient: wrap(patients.get(f._pid)) });
const norm = (s) => String(s || '').toLowerCase();

const root = {
  patient: ({ id }) => wrap(patients.get(id)),
  patients: ({ service, pathologie, risque, recherche }) => [...patients.values()]
    .filter((p) => (!service || norm(p.service) === norm(service)) && (!pathologie || norm(p.pathologie).includes(norm(pathologie)))
      && (!risque || p.risque === risque) && (!recherche || norm(`${p.nom} ${p.prenom} ${p.id}`).includes(norm(recherche)))).map(wrap),
  services: () => [...new Set([...patients.values()].map((p) => p.service))].sort(),
  statistiques: () => {
    const all = [...patients.values()];
    return { totalPatients: all.length, alertesNonTraitees: all.reduce((n, p) => n + p._alertes.filter((a) => !a.traitee).length, 0),
      parRisque: ['FAIBLE', 'MOYEN', 'ELEVE', 'CRITIQUE'].map((r) => ({ risque: r, total: all.filter((p) => p.risque === r).length })) };
  },
  fichesIntervention: ({ limit }) => fiches.slice(0, limit).map(wrapFiche),
  creerFicheIntervention: ({ input }) => {
    const p = patients.get(input.patientId);
    if (!p) throw new Error(`Patient inconnu : ${input.patientId}`);
    const now = new Date().toISOString();
    p._alertes.unshift({ id: `AL-${seqAlerte++}`, type: input.typeAlerte, severite: input.severite, message: input.message, horodatage: now, traitee: false });
    if (input.valeurs) p._constantes.unshift({ horodatage: now, frequenceCardiaque: null, spo2: null, temperature: null, tensionSystolique: null, tensionDiastolique: null, frequenceRespiratoire: null, ...input.valeurs });
    if (input.severite === 'CRITICAL') p.risque = 'CRITIQUE';
    const f = { id: `FI-${String(seqFiche++).padStart(4, '0')}`, _pid: p.id, creeLe: now, typeAlerte: input.typeAlerte, severite: input.severite, message: input.message,
      valeurs: input.valeurs || null, droitsOuverts: input.droitsOuverts, tauxRemboursement: input.tauxRemboursement ?? null,
      actionType: input.actionType, actionReference: input.actionReference, actionDetail: input.actionDetail || null, statut: 'EN_COURS' };
    fiches.unshift(f);
    return wrapFiche(f);
  },
  acquitterAlerte: ({ patientId, alerteId }) => {
    const a = patients.get(patientId)?._alertes.find((x) => x.id === alerteId);
    if (a) a.traitee = true;
    return a || null;
  },
};

const app = express();
app.use(cors());
app.get('/health', (_q, r) => r.json({ status: 'UP', service: 'graphql-service' }));
app.get('/schema.graphql', (_q, r) => r.type('text/plain').send(sdl));
app.all('/graphql', createHandler({ schema, rootValue: root }));
app.listen(PORT, () => console.log(`[graphql] Tableau de bord médical sur :${PORT}/graphql`));
