# Architecture

## Vue d'ensemble (microservices)
```mermaid
flowchart LR
  subgraph Client
    W[Client Web<br/>nginx :3000]
  end
  W -->|HTTPS/JSON · XML · SSE| G[API Gateway :8080<br/>JWT · RBAC · rate-limit]
  G -->|SOAP/XML| S1[Dossier Patient & CNAM<br/>SOAP :4001]
  G -->|REST/JSON| S2[Portail Patient<br/>REST :4002]
  G -->|GraphQL| S3[Tableau de bord<br/>GraphQL :4003]
  G -->|gRPC client → SSE| S4[Télémétrie<br/>gRPC :4004]
  G --> O[Orchestrateur :4005]
  IoT[Capteurs IoT virtuels<br/>script] -->|gRPC bidi-stream| S4
  S4 -->|SubscribeAlerts<br/>gRPC server-stream| O
  O -->|SOAP| S1
  O -->|REST| S2
  O -->|GraphQL mutation| S3
```

## Séquence du workflow d'urgence
```mermaid
sequenceDiagram
  participant C as Capteur IoT
  participant T as Télémétrie (gRPC)
  participant O as Orchestrateur
  participant A as Assurance (SOAP)
  participant P as Portail (REST)
  participant D as Dashboard (GraphQL)
  participant M as Médecin (Web)
  C->>T: StreamReadings (mesures en continu)
  T-->>O: Alert CRITICAL (SubscribeAlerts)
  O->>A: verifierDroitsCNAM(patient, URG)
  A-->>O: droitsOuverts, taux
  alt alerte critique
    O->>P: POST /ambulances
  else autre
    O->>P: POST /appointments/urgence
  end
  P-->>O: référence de l'action
  O->>D: creerFicheIntervention(...)
  D-->>M: fiche enrichie (tableau de bord)
```

## Routage de la Gateway
| Route externe | Cible interne | Rôles autorisés |
|---|---|---|
| `POST /api/auth/login` | (Gateway) | public |
| `/api/soap` | `soap-service:4001/soap` | admin, médecin |
| `/api/rest/*` | `rest-service:4002/*` | admin, médecin, patient (son dossier) |
| `/api/graphql` | `graphql-service:4003/graphql` | admin, médecin |
| `/api/orchestrator/*` | `orchestrator:4005/*` | admin, médecin |
| `/api/telemetry/stream` (SSE), `/inject`, `/latest/:id` | pont gRPC vers `grpc-service:4004` | admin, médecin |
| `/api/health` | agrège la santé de tous les services | public |

## Jeu de données commun
| Patient | Service | Pathologie | Risque | Droits CNAM |
|---|---|---|---|---|
| P001 Ahmed Ben Salah | Cardiologie | Insuffisance cardiaque | élevé | ouverts |
| P002 Fatma Trabelsi | Pneumologie | Asthme sévère | moyen | ouverts |
| P003 Mohamed Gharbi | Cardiologie | Arythmie (FA) | critique | ouverts |
| P004 Leila Mansouri | Endocrinologie | Diabète type 2 | faible | ouverts |
| P005 Sami Jebali | Gériatrie | Risque de chute | élevé | **expirés** (cas de test du workflow) |
