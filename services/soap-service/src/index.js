// Service 1 — Dossier Patient Informatisé & Facturation Assurance (SOAP)
const http = require('http');
const soap = require('soap');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4001;
const LOCATION = process.env.SOAP_PUBLIC_URL || `http://localhost:${PORT}/soap`;
const wsdl = fs.readFileSync(path.join(__dirname, '../wsdl/dossier-patient.wsdl'), 'utf8').replace('__LOCATION__', LOCATION);

// ---- Nomenclature simplifiée : lettre-clé -> libellé, tarif de base (TND), taux CNAM ----
const ACTES = {
  C:   { libelle: 'Consultation médecin généraliste', tarif: 25,  taux: 80 },
  CS:  { libelle: 'Consultation médecin spécialiste', tarif: 40,  taux: 80 },
  K:   { libelle: 'Acte chirurgical / technique',     tarif: 120, taux: 80 },
  Z:   { libelle: 'Imagerie / radiologie',            tarif: 60,  taux: 50 },
  AMI: { libelle: 'Soins infirmiers à domicile',      tarif: 15,  taux: 50 },
  URG: { libelle: 'Intervention urgente à domicile',  tarif: 80,  taux: 100 },
};

// ---- Base assurés (simulation d'un SI legacy) ----
const ASSURES = {
  P001: { nom: 'Ahmed Ben Salah', matricule: '10234567', regime: 'CNAM - Salarié (CNSS)',        actif: true,  fin: '2027-12-31', plafond: 1500 },
  P002: { nom: 'Fatma Trabelsi',  matricule: '10345678', regime: 'CNAM - Salarié (CNSS)',        actif: true,  fin: '2027-06-30', plafond: 1200 },
  P003: { nom: 'Mohamed Gharbi',  matricule: '10456789', regime: 'CNAM - Retraité (CNRPS)',      actif: true,  fin: '2027-12-31', plafond: 2000 },
  P004: { nom: 'Leila Mansouri',  matricule: '10567890', regime: 'CNAM - Fonctionnaire (CNRPS)', actif: true,  fin: '2027-09-30', plafond: 900 },
  P005: { nom: 'Sami Jebali',     matricule: '10678901', regime: 'CNAM - Salarié (CNSS)',        actif: false, fin: '2026-03-31', plafond: 0 },
};

const HISTORIQUE = {
  P001: [['2026-09-12', 'CS', 'Dr. Karim Haddad'], ['2026-06-03', 'Z', 'Dr. Walid Chebbi'], ['2026-02-18', 'CS', 'Dr. Karim Haddad']],
  P002: [['2026-10-02', 'CS', 'Dr. Nadia Ben Amor'], ['2026-07-21', 'C', 'Dr. Walid Chebbi']],
  P003: [['2026-10-20', 'URG', 'Dr. Karim Haddad'], ['2026-08-11', 'CS', 'Dr. Karim Haddad'], ['2026-05-05', 'K', 'Dr. Karim Haddad']],
  P004: [['2026-09-30', 'CS', 'Dr. Sonia Mejri'], ['2026-04-14', 'C', 'Dr. Walid Chebbi']],
  P005: [['2026-01-09', 'C', 'Dr. Walid Chebbi']],
};

const money = (n) => Math.round(n * 1000) / 1000;
const actes = []; // feuilles de soins
let seq = 1000;
for (const [pid, rows] of Object.entries(HISTORIQUE)) {
  rows.forEach(([d, code, med], i) => {
    const a = ACTES[code];
    actes.push({ idPatient: pid, numeroFeuille: `FS-2026-${pid}-${i + 1}`, dateActe: d, codeActe: code, libelle: a.libelle,
      medecin: med, montantTotal: a.tarif, tauxRemboursement: a.taux, montantRembourse: money(a.tarif * a.taux / 100) });
  });
}

const fault = (code, msg) => ({ Fault: { faultcode: `soap:${code}`, faultstring: msg } });
const requirePatient = (id) => { const a = ASSURES[id]; if (!a) throw fault('Client', `Patient inconnu : ${id}`); return a; };
const requireActe = (c) => { const a = ACTES[c]; if (!a) throw fault('Client', `Code acte invalide : ${c}`); return a; };

const service = {
  DossierPatientService: { DossierPatientPort: {
    verifierDroitsCNAM({ idPatient, matriculeCNAM, codeActe }) {
      const as = requirePatient(idPatient); const acte = requireActe(codeActe);
      let motif = 'Droits ouverts'; let ok = true;
      if (as.matricule !== String(matriculeCNAM)) { ok = false; motif = 'Matricule CNAM ne correspond pas au patient'; }
      else if (!as.actif) { ok = false; motif = `Droits expirés depuis le ${as.fin} (cotisations non à jour)`; }
      return { droitsOuverts: ok, assure: as.nom, regime: as.regime,
        tauxRemboursement: ok ? acte.taux : 0, plafondRestant: ok ? as.plafond : 0, dateFinValidite: as.fin, motif };
    },
    emettreFeuilleDeSoins({ idPatient, codeActe, dateActe, medecin, coefficient }) {
      const as = requirePatient(idPatient); const acte = requireActe(codeActe);
      if (!as.actif) throw fault('Client', 'Droits CNAM non ouverts : feuille de soins refusée');
      const coef = Math.max(1, parseInt(coefficient || 1, 10));
      const total = money(acte.tarif * coef); const rb = money(total * acte.taux / 100);
      const numero = `FS-${new Date().getFullYear()}-${idPatient}-${++seq}`;
      const emission = new Date().toISOString();
      const certificat = crypto.createHash('sha256').update([numero, idPatient, codeActe, total, emission].join('|')).digest('hex').slice(0, 32).toUpperCase();
      actes.unshift({ idPatient, numeroFeuille: numero, dateActe: String(dateActe).slice(0, 10), codeActe, libelle: acte.libelle,
        medecin, montantTotal: total, tauxRemboursement: acte.taux, montantRembourse: rb });
      return { numeroFeuille: numero, statut: 'CERTIFIEE', montantTotal: total, tauxRemboursement: acte.taux,
        montantRembourse: rb, resteACharge: money(total - rb), dateEmission: emission, certificat };
    },
    consulterHistorique({ idPatient }) {
      const as = requirePatient(idPatient);
      return { idPatient, assure: as.nom, acte: actes.filter((a) => a.idPatient === idPatient).map(({ idPatient: _, ...r }) => r) };
    },
    comparerGaranties({ idPatient, codeActe1, codeActe2 }) {
      const as = requirePatient(idPatient);
      const build = (code) => { const a = requireActe(code); const taux = as.actif ? a.taux : 0; const rb = money(a.tarif * taux / 100);
        return { codeActe: code, libelle: a.libelle, tarifBase: a.tarif, tauxRemboursement: taux, montantRembourse: rb, resteACharge: money(a.tarif - rb) }; };
      const p1 = build(codeActe1); const p2 = build(codeActe2);
      return { priseEnCharge1: p1, priseEnCharge2: p2,
        meilleureCouverture: p1.tauxRemboursement >= p2.tauxRemboursement ? codeActe1 : codeActe2,
        ecartRemboursement: money(Math.abs(p1.montantRembourse - p2.montantRembourse)) };
    },
  } },
};

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.setHeader('Content-Type', 'application/json'); return res.end('{"status":"UP","service":"soap-service"}'); }
  res.statusCode = 404; res.end('Not found');
});
server.listen(PORT, () => {
  soap.listen(server, { path: '/soap', services: service, xml: wsdl, suppressStack: true });
  console.log(`[soap] Dossier Patient prêt sur ${LOCATION}?wsdl`);
});
