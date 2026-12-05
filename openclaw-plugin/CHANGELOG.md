# Changelog

## 4.7.1 (2026-12-05)

### Fix: ingest non si attivava su OpenClaw 2026.12.x (causa radice)

Con il Plugin SDK 2026.12 `api.config` è l'intera config del gateway, mentre la
config del plugin arriva in `api.pluginConfig`. Il plugin leggeva
`api.config.ingest` → sempre `undefined` → ingest sempre off anche con
`ingest.enabled=true` in `openclaw.json`.

- **Config**: tutti i blocchi (ingest, semantic, curator) ora letti da
  `api.pluginConfig` (fallback `api.config` per SDK più vecchi).
- **Hook message_received**: allineato al payload SDK 2026.12
  (`content`/`bodyForAgent`; `sessionKey` dal contesto hook, 2° argomento).
- **Hook agent_end**: la risposta assistente ora è estratta da
  `event.messages` (ultimo messaggio `role=assistant`, content stringa o
  blocchi `{type:'text'}`); fallback sui vecchi campi.
- **Identità sessioni**: dominio = `sessionKey` verbatim (compatibile con
  `memory_recall_session`); la chiave buffer/hash usa separatori normalizzati
  `_`. Eliminato il merge di sessioni senza chiave su `unknown` (i messaggi
  senza sessionKey vengono scartati con warning).
- **RAM**: il buffer viene liberato dopo il flush riuscito (dedup idempotente
  per hash contenuto: nessun messaggio duplicato né perso).
- **Lifecycle**: flush finale + `clearInterval` su `gateway_stop`; flush
  immediato su `session_end`; timer `unref()` mantenuto.
- **Gestione errori**: gli errori degli hook non sono più muti (warn loggato,
  senza contenuti sensibili).
- **Retention**: precedenza esplicita — config OpenClaw
  (`ingest.retention_days`) > `plugin_settings.retention_days` (DB) > default 7.
- **Manifest**: versione 4.7.1; descrizione allineata (52 tool); aggiunto
  schema config `curator` (prima assente da configSchema con
  additionalProperties=false).
- **Privacy-first invariato**: ingest disabilitato di default.

**Test**: nuovo `src/ingest.test.ts` (5 test: config da pluginConfig, payload
hook 2026.12, persistenza + digest, no-merge unknown, 52 tool). Suite: 14/14.


## 4.6.0 (2026-10-17)

### New: Binding Rules — regole vincolanti

Gestione regole fondamentali che vengono caricate all'avvio di ogni sessione e inserite nel contesto come direttive ad alta priorità.

**Nuovi tool (4):**
- `memory_rules_get_binding` — restituisce le regole attive ordinate per priorità
- `memory_rules_add` — aggiunge una nuova regola (testo, categoria, priorità)
- `memory_rules_remove` — disattiva una regola esistente
- `memory_rules_list_all` — elenca tutte le regole (attive e disattivate)

**Nuova tab Web UI "Regole":**
- Card con descrizione, form di aggiunta (testo + categoria + priorità)
- Lista regole con toggle attiva/disattiva
- Contatore regole totali/attive

**Database:**
- Nuova tabella `binding_rules` (id, rule_text, category, priority, active, created_at, updated_at)
- Creazione automatica all'avvio del plugin (CREATE TABLE IF NOT EXISTS)

**Categorie disponibili:** general, destructive, external, privacy, domain
**Priorità:** 1 (massima) — 10 (minima)

## 4.5.9 (2026-10-14)

- Semantic search default ON
- WAL mode + busy_timeout 5s
- Fix regressione null intermittenti su memory_recall

## 4.5.8 (2026-10-13)

- WAL mode per eliminare lock SQLite intermittenti
- Logging su tutti i tool

## 4.5.7 (2026-10-13)

- Fix doctor contract handshake (stateMigrations vuote)
