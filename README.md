# SmartCare — Plateforme d'hôpital connecté & suivi de santé à domicile

Projet 3ᵉ année ING GINF — *Service Oriented Computing* (2026-2027).
Plateforme de **microservices interopérables** : 4 services métier (SOAP, REST, GraphQL, gRPC), un **orchestrateur** de processus métier, une **API Gateway** et un **client web unique**, le tout conteneurisé avec Docker.

```
 Capteurs IoT virtuels ──gRPC stream──▶ ┌──────────────┐
                                        │ Télémétrie   │──alertes──▶ Orchestrateur ──▶ SOAP / REST / GraphQL
 Navigateur ◀──── Client Web ◀───▶ API Gateway ◀──────▶ │ gRPC  (4004)│
                                        └──────────────┘
```

| # | Microservice | Protocole | Port | Rôle |
|---|---|---|---|---|
| 1 | `soap-service` | **SOAP** (WSDL) | 4001 | Dossier patient & facturation CNAM : `verifierDroitsCNAM`, `emettreFeuilleDeSoins`, `consulterHistorique`, `comparerGaranties` |
| 2 | `rest-service` | **REST** (OpenAPI) | 4002 | Portail patient : créneaux, CRUD rendez-vous, prescriptions, profil, dépêche d'ambulance |
| 3 | `graphql-service` | **GraphQL** (SDL) | 4003 | Tableau de bord médical : dossier en une requête, filtres dynamiques, historique paginé, fiches d'intervention |
| 4 | `grpc-service` | **gRPC** (.proto) | 4004 | Télémétrie temps réel & détection de seuils critiques (streaming bidirectionnel / server-streaming) |
| – | `sensors` | gRPC client | – | Capteurs IoT virtuels (simple script) |
| – | `orchestrator` | REST + SSE | 4005 | Workflow « prise en charge d'une alerte médicale à domicile » |
| – | `gateway` | HTTP | 8080 | Point d'entrée unique : JWT, RBAC, rate-limit, routage, pont gRPC→SSE |
| – | `web` | HTTP | 3000 | Client web (nginx) — ne parle qu'à la Gateway |

## Démarrage rapide

### Avec Docker (recommandé)
```bash
docker compose up --build
# Client web : http://localhost:3000     API Gateway : http://localhost:8080
```

### Sans Docker (Node.js ≥ 18)
```bash
for s in soap-service rest-service graphql-service grpc-service orchestrator gateway; do (cd services/$s && npm install); done
scripts/run-local.sh          # démarre tout ; client web sur http://localhost:8080
node tests/e2e.js             # 23 tests de bout en bout via la Gateway
scripts/stop-local.sh
```

### Comptes de démonstration
| Identifiant | Mot de passe | Rôle | Accès |
|---|---|---|---|
| `drhaddad` | `medecin123` | médecin | tous les onglets |
| `admin` | `admin123` | admin | tous les onglets |
| `ahmed` | `patient123` | patient (P001) | uniquement son portail REST |

## Démonstration conseillée (5 min)
1. Connexion **médecin** → *Tableau de bord* : filtrer par service / risque, ouvrir un dossier (GraphQL), voir la requête envoyée.
2. *Assurance CNAM* : vérifier les droits de **P005** (expirés) vs **P001**, émettre une feuille de soins, comparer `CS` vs `Z`, déplier les enveloppes SOAP.
3. *Rendez-vous* : réserver, déplacer, annuler (REST) ; se connecter en **patient** pour voir le RBAC.
4. *Télémétrie* : voir les moniteurs en direct, cliquer **Déclencher l'incident** (crise cardiaque).
5. *Workflow urgence* : suivre en direct gRPC → SOAP → REST → GraphQL ; la fiche d'intervention apparaît sur le tableau de bord.

## Processus métier orchestré (Partie A)
Déclenché automatiquement pour toute alerte `CRITICAL` reçue via gRPC :
1. **gRPC** — réception de l'alerte (flux `SubscribeAlerts`).
2. **SOAP** — `verifierDroitsCNAM(acte=URG)` : droits ouverts ? taux de remboursement ?
3. **REST** — `POST /ambulances` (critique) ou `POST /appointments/urgence` ; si les droits sont expirés, la prise en charge est maintenue « à titre d'avance » (urgence vitale) et signalée.
4. **GraphQL** — mutation `creerFicheIntervention` : ajoute l'alerte, les constantes et la couverture au dossier ; visible immédiatement sur le tableau de bord.

Diagrammes détaillés : [`docs/architecture.md`](docs/architecture.md).

## Contrats d'interface (documentation technique)
| Protocole | Fichier | Exposé via la Gateway |
|---|---|---|
| OpenAPI 3 | `services/rest-service/openapi.yaml` | `/api/rest/openapi.yaml` |
| WSDL | `services/soap-service/wsdl/dossier-patient.wsdl` | `/api/soap?wsdl` |
| SDL GraphQL | `services/graphql-service/schema.graphql` | `/api/graphql-schema` |
| Protocol Buffers | `proto/telemetry.proto` | `/api/telemetry.proto` |

(Tous consultables dans l'onglet **Contrats API** du client, avec un jeton valide.)

## Choix techniques
- **Node.js 20** pour tous les services (bibliothèques : `soap`, `express`, `graphql` + `graphql-http`, `@grpc/grpc-js`).
- **SOAP** : document/literal, nomenclature en lettres-clés (C, CS, K, Z, AMI, URG), taux CNAM 100/80/50 %, `Fault` SOAP pour les erreurs métier.
- **gRPC** : règles de détection (FC ≥ 180 ou ≤ 30 → crise cardiaque ; SpO₂ < 88 % → détresse respiratoire ; chute ; fièvre ≥ 39,5 °C…), anti-flood de 20 s par patient et par type d'alerte.
- **Gateway** : les navigateurs ne parlent pas gRPC natif → la Gateway ouvre les flux gRPC et les diffuse en **Server-Sent Events**.
- **Sécurité** : JWT (8 h), contrôle d'accès par rôle, un patient n'accède qu'à son dossier, rate-limiting (600 req/min).
- **Données** : en mémoire (démonstration) ; redémarrer un conteneur réinitialise ses données.

## Limites connues / pistes d'extension
- Persistance (PostgreSQL / MongoDB), WS-Security (UsernameToken/signature) sur le service SOAP, TLS entre services.
- Remplacer le mot de passe en clair de `USERS` dans la Gateway par un fournisseur d'identité (Keycloak).
- Ajouter un service de notifications (SMS / e-mail) dans l'orchestrateur, ou un client mobile.
