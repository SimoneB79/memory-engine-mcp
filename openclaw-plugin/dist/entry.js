/**
 * Memory Engine TS — plugin entry with native hooks.
 * Tools (17) + periodic session ingest & digest (flush ogni 60s solo se ci sono nuovi messaggi).
 */
import { Type } from "typebox";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createTools, VERSION } from "./tools.js";
import { Curator } from "./curator.js";
import { buildAdminDefs } from "./admin.js";
import { buildSemanticDefs } from "./semantic.js";
import { buildMaintenanceDefs } from "./maintenance.js";
import { buildSessionDigest } from "./digest.js";
import { registerRulesHook } from "./hooks.js";
import { createHash } from "node:crypto";
/** Il gateway puo' passare un tool-call id (stringa) come primo argomento:
 *  i params stanno in uno degli argomenti successivi, o in un envelope. */
const PARAM_KEYS = ["query", "title", "content", "id", "session_id", "atom_id", "from_id", "to_id", "relation", "task_description", "task_type", "mistake", "correction", "old_atom_id", "limit", "domain", "type", "confidence", "depth", "strength", "token_budget", "body", "reason"];
function normalizeParams(a, rest = []) {
    const merged = {};
    const cands = [a, ...rest].filter((x) => x && typeof x === "object" && !Array.isArray(x));
    for (const c of cands) {
        for (const k of ["arguments", "input", "params", "args"]) {
            if (c[k] && typeof c[k] === "object" && !Array.isArray(c[k]))
                Object.assign(merged, c[k]);
        }
    }
    for (const c of cands) {
        for (const k of Object.keys(c)) {
            if (!(k in merged))
                merged[k] = c[k];
        }
    }
    return merged;
}
const T = Type;
/** Wrap nel tool-result shape richiesto dal contract "tools" di OpenClaw. */
function wrapResult(result) {
    const text = typeof result === "string" ? result : JSON.stringify(result ?? null);
    return { content: [{ type: "text", text }] };
}
export default definePluginEntry({
    id: "memory-engine",
    name: "Memory Engine",
    description: "Memory Engine ported as native OpenClaw tools + periodic session ingest & digest.",
    register(api) {
        const dbPath = process.env.MEMORY_DB_PATH ?? "/data/memory.db";
        const me = createTools(dbPath);
        // ── Config access (fix v4.7.1) ──
        // SDK >= 2026.12: api.pluginConfig è la config del plugin (plugins.entries.<id>.config),
        // api.config è l'intera config del gateway. Versioni precedenti usavano api.config
        // anche per la config del plugin: fallback mantenuto per compatibilità.
        const pluginCfg = api.pluginConfig ?? api.config ?? {};
        const curator = new Curator(me.__db, me.__engine, pluginCfg.curator ?? {});
        const ingestCfg = pluginCfg.ingest ?? {};
        const semanticCfg = pluginCfg.semantic ?? {};
        const semanticDefault = semanticCfg.default_enabled !== false;
        const ingestEnabled = ingestCfg.enabled === true;
        const retentionDays = Number(ingestCfg.retention_days ?? 7);
        const logger = api.logger ?? console;
        // ── Binding rules injection (v4.7.0): regole vincolanti nel contesto di ogni turno ──
        registerRulesHook(api, me, logger);
        // ── Tools ─────────────────────────────────────────────
        const defs = [
            { name: "memory_version", description: "Memory Engine TS version.", parameters: T.Object({}), execute: () => me.version() },
            { name: "memory_recall", description: "Smart recall of past memories. Query short and specific. semantic=true merges embedding search.", parameters: T.Object({ query: T.String(), limit: T.Optional(T.Number()), domain: T.Optional(T.String()), semantic: T.Optional(T.Boolean()) }), execute: (a) => me.recall(a.query, a.limit ?? 5, a.domain, a.semantic ?? semanticDefault) },
            { name: "memory_recall_session", description: "Recall messages from a specific OpenClaw session (search within session/ domain atoms).", parameters: T.Object({ session_id: T.String(), query: T.String(), limit: T.Optional(T.Number()) }), execute: (a) => me.recall_session(a.session_id, a.query, a.limit ?? 10) },
            { name: "memory_remember", description: "Save a durable memory (fact, decision, procedure, preference).", parameters: T.Object({ title: T.String(), content: T.String(), type: T.Optional(T.String()), domain: T.Optional(T.String()), confidence: T.Optional(T.Number()) }), execute: (a) => me.remember(a.title, a.content, a.type ?? "fact", a.domain ?? "general", a.confidence ?? 0.8) },
            { name: "memory_working_set", description: "Task context pack with token budget.", parameters: T.Object({ query: T.String(), domain: T.Optional(T.String()), limit: T.Optional(T.Number()), token_budget: T.Optional(T.Number()) }), execute: (a) => me.working_set(a.query, a.domain, a.limit ?? 8, a.token_budget ?? 2000) },
            { name: "memory_get_atom", description: "Full atom by id.", parameters: T.Object({ id: T.String() }), execute: (a) => me.get_atom(a.id) },
            { name: "memory_list_atoms", description: "List atoms by domain/type.", parameters: T.Object({ domain: T.Optional(T.String()), type: T.Optional(T.String()), limit: T.Optional(T.Number()) }), execute: (a) => me.list_atoms(a.domain, a.type, a.limit ?? 50) },
            { name: "memory_link", description: "Bond two atoms.", parameters: T.Object({ from_id: T.String(), to_id: T.String(), relation: T.String(), strength: T.Optional(T.Number()) }), execute: (a) => me.link(a.from_id, a.to_id, a.relation, a.strength) },
            { name: "memory_search_graph", description: "BFS graph traversal.", parameters: T.Object({ atom_id: T.String(), depth: T.Optional(T.Number()) }), execute: (a) => me.search_graph(a.atom_id, a.depth ?? 2) },
            { name: "memory_contradict", description: "New atom supersedes old one.", parameters: T.Object({ old_atom_id: T.String(), title: T.String(), body: T.Optional(T.String()), reason: T.Optional(T.String()) }), execute: (a) => me.memory_contradict(a.old_atom_id, a.title, a.body ?? "", a.reason ?? "") },
            { name: "memory_impact", description: "What depends on an atom.", parameters: T.Object({ atom_id: T.String(), depth: T.Optional(T.Number()) }), execute: (a) => me.memory_impact(a.atom_id, a.depth ?? 2) },
            { name: "memory_preference_search", description: "Search stable preferences.", parameters: T.Object({ query: T.Optional(T.String()), limit: T.Optional(T.Number()) }), execute: (a) => me.preference_search(a.query, undefined, a.limit ?? 20) },
            { name: "memory_error_check", description: "Known errors for a task.", parameters: T.Object({ task_description: T.String() }), execute: (a) => me.error_check(a.task_description) },
            { name: "memory_error_log", description: "Log mistake + correction.", parameters: T.Object({ task_type: T.String(), mistake: T.String(), correction: T.String() }), execute: (a) => me.error_log(a.task_type, a.mistake, a.correction) },
            { name: "memory_stats", description: "Memory statistics.", parameters: T.Object({}), execute: () => me.stats() },
            { name: "memory_session_summary", description: "Digest of a session.", parameters: T.Object({ session_id: T.String() }), execute: (a) => me.session_summary(a.session_id) },
            { name: "memory_generate_session_digest", description: "Generate digest atom for a session.", parameters: T.Object({ session_id: T.String() }), execute: (a) => me.generate_session_digest(a.session_id) },
            { name: "memory_admin", description: "Admin jobs pointer.", parameters: T.Object({}), execute: () => me._admin_note() },
            { name: "memory_curator_run", description: "Conservative curation pass: compact, bonds, isolated classification, promotions, merges. dry_run default true.", parameters: T.Object({ dry_run: T.Optional(T.Boolean()), auto_apply: T.Optional(T.Boolean()), max_atoms: T.Optional(T.Number()) }), execute: (a) => curator.run(a.dry_run ?? true, a.auto_apply ?? false, a.max_atoms) },
            { name: "memory_cognitive_status", description: "Cognitive health metrics for the memory graph.", parameters: T.Object({}), execute: () => curator.status() },
            // ── Binding Rules (v4.6.4) ──
            { name: "memory_rules_get_binding", description: "Get active binding rules.", parameters: T.Object({}), execute: () => me.rules_get_binding() },
            { name: "memory_rules_add", description: "Add a binding rule.", parameters: T.Object({ rule_text: T.String(), category: T.Optional(T.String()), priority: T.Optional(T.Number()) }), execute: (a) => me.rules_add(a.rule_text, a.category ?? "general", a.priority ?? 5) },
            { name: "memory_rules_remove", description: "Deactivate a binding rule by id.", parameters: T.Object({ id: T.Number() }), execute: (a) => me.rules_remove(a.id) },
            { name: "memory_rules_list_all", description: "List all binding rules.", parameters: T.Object({}), execute: () => me.rules_list_all() },
            { name: "memory_rules_set_active", description: "Activate or deactivate a binding rule.", parameters: T.Object({ id: T.Number(), active: T.Boolean() }), execute: (a) => me.rules_set_active(a.id, a.active) },
            { name: "memory_rules_delete", description: "Permanently delete a binding rule by id.", parameters: T.Object({ id: T.Number() }), execute: (a) => me.rules_delete(a.id) },
        ];
        for (const d of buildAdminDefs(me.__db))
            defs.push(d);
        for (const d of buildSemanticDefs(me.__db, curator))
            defs.push(d);
        for (const d of buildMaintenanceDefs(me.__db, dbPath))
            defs.push(d);
        for (const d of defs) {
            api.registerTool({
                name: d.name,
                description: d.description,
                parameters: d.parameters,
                execute: async (a, ...rest) => {
                    const t0 = Date.now();
                    const params = normalizeParams(a, rest);
                    const paramStr = JSON.stringify(params).slice(0, 200);
                    try {
                        const raw = await d.execute(params);
                        const ms = Date.now() - t0;
                        // WARN se risultato vuoto/null (diagnostica problemi intermittenti)
                        if (raw === null || raw === undefined) {
                            logger.warn?.("[memory-engine] " + d.name + " -> NULL/UNDEFINED (" + ms + "ms) params=" + paramStr);
                        }
                        else if (Array.isArray(raw) && raw.length === 0) {
                            logger.info?.("[memory-engine] " + d.name + " -> 0 results (" + ms + "ms) params=" + paramStr);
                        }
                        else {
                            const size = Array.isArray(raw) ? raw.length + " items" : typeof raw;
                            logger.info?.("[memory-engine] " + d.name + " -> " + size + " (" + ms + "ms)");
                        }
                        return wrapResult(raw);
                    }
                    catch (err) {
                        const ms = Date.now() - t0;
                        logger.error?.("[memory-engine] " + d.name + " ERROR (" + ms + "ms): " + String(err?.message ?? err) + " | stack=" + String(err?.stack ?? "n/a").slice(0, 500) + " params=" + paramStr);
                        throw err;
                    }
                },
            }, { contract: "tools" });
        }
        // ── Periodic ingest + digest (flush solo se cambiato) ──
        const buffer = new Map();
        // ── Session identity (fix v4.7.1) ──
        // Il sessionKey arriva nel contesto dell'hook (2° arg) e/o nell'event.
        // Dominio = sessionKey verbatim (compatibile con memory_recall_session);
        // chiave buffer/hash = sessionKey normalizzato (separatori -> "_", niente merge su "unknown").
        function sessionKeysOf(event, ctx) {
            const raw = String(event?.sessionKey ?? ctx?.sessionKey ?? event?.sessionId ?? ctx?.sessionId ?? "").trim();
            if (!raw)
                return { sid: "", domain: "" };
            const sid = raw.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
            return { sid, domain: raw.slice(0, 128) };
        }
        /** Estrae il testo dell'ultima risposta assistente dall'event agent_end (SDK 2026.12:
         *  event.messages = messaggi finali del run, content stringa o blocchi {type:'text'}). */
        function assistantReplyOf(event) {
            try {
                const msgs = Array.isArray(event?.messages) ? event.messages : [];
                for (let i = msgs.length - 1; i >= 0; i--) {
                    const m = msgs[i];
                    if (!m || m.role !== "assistant")
                        continue;
                    const c = m.content;
                    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n") : "";
                    const t = String(text).trim();
                    if (t)
                        return t;
                }
            }
            catch { /* fallthrough */ }
            return String(event?.reply ?? event?.finalMessage ?? event?.text ?? "").trim();
        }
        api.on("message_received", (event, ctx) => {
            try {
                if (!ingestEnabled)
                    return;
                const { sid, domain } = sessionKeysOf(event, ctx);
                if (!sid) {
                    logger.warn?.("[memory-engine] ingest: message_received senza sessionKey, messaggio non acquisito");
                    return;
                }
                const content = String(event?.content ?? event?.bodyForAgent ?? event?.body ?? event?.text ?? "").slice(0, 2000);
                if (!content)
                    return;
                const arr = buffer.get(sid) ?? [];
                arr.push({ sessionId: domain, role: "user", content, ts: new Date().toISOString() });
                buffer.set(sid, arr);
            }
            catch (err) {
                // never break inbound: diagnostica senza contenuto
                logger.warn?.("[memory-engine] message_received hook error: " + String(err?.message ?? err));
            }
        });
        api.on("agent_end", (event, ctx) => {
            try {
                if (!ingestEnabled)
                    return;
                const { sid, domain } = sessionKeysOf(event, ctx);
                if (!sid) {
                    logger.warn?.("[memory-engine] ingest: agent_end senza sessionKey, risposta non acquisita");
                    return;
                }
                const text = assistantReplyOf(event).slice(0, 1000);
                if (!text)
                    return;
                const arr = buffer.get(sid) ?? [];
                arr.push({ sessionId: domain, role: "assistant", content: text, ts: new Date().toISOString() });
                buffer.set(sid, arr);
            }
            catch (err) {
                logger.warn?.("[memory-engine] agent_end hook error: " + String(err?.message ?? err));
            }
        });
        /** Precedenza retention (fix v4.7.1): config OpenClaw esplicita
         *  (plugins.entries.memory-engine.config.ingest.retention_days) > plugin_settings
         *  (tabella SQLite, override runtime) > default 7. */
        function effectiveRetentionDays() {
            const cfgDays = Number(ingestCfg.retention_days);
            if (ingestCfg.retention_days !== undefined && Number.isFinite(cfgDays) && cfgDays > 0)
                return cfgDays;
            try {
                me.__db.prepare("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value TEXT)").run();
                const row = me.__db.prepare("SELECT value FROM plugin_settings WHERE key='retention_days'").get();
                if (row && Number(row.value) > 0)
                    return Number(row.value);
            }
            catch (err) {
                logger.warn?.("[memory-engine] plugin_settings read error: " + String(err?.message ?? err));
            }
            return 7;
        }
        function flushSession(sid) {
            const db = me.__db;
            const retention = effectiveRetentionDays();
            const now = Math.floor(Date.now() / 1000);
            const msgs = buffer.get(sid) ?? [];
            if (msgs.length === 0)
                return; // nessun nuovo messaggio: skip
            const domain = "session/" + (msgs[0]?.sessionId || sid); // sessionKey verbatim
            const fresh = msgs;
            // ingest session_msg atoms (dedup via content hash)
            for (const m of fresh) {
                const hash = createHash("md5").update(sid + "|" + m.role + "|" + m.content).digest("hex").slice(0, 12);
                const atomId = "smsg_" + hash;
                db.prepare("INSERT OR IGNORE INTO atoms (id, type, memory_tier, domain, title, body, confidence, status, source, weight, tags, meta, created_at, updated_at, accessed_at, ttl) VALUES (?,?,?,?,?,?,?,'active','ai',1.0,'[]','{}',?,?,?,?)").run(atomId, "session_msg", "episodic", domain, "[" + m.role + "] " + m.content.slice(0, 60), JSON.stringify({ role: m.role, content: m.content, timestamp: m.ts }), 0.7, now, now, now, now + retention * 86400);
            }
            // digest from ingested atoms (uses session_msg domain rows)
            const draft = buildSessionDigest(db, domain.slice("session/".length), { ocSessionId: domain.slice("session/".length) });
            if (draft) {
                db.prepare("INSERT OR REPLACE INTO atoms (id, type, memory_tier, domain, title, body, confidence, status, source, weight, tags, meta, created_at, updated_at, accessed_at, ttl) VALUES (?,?,?,?,?,?,0.7,'active','ai',1.0,'[]','{}',?,?,?,?)").run(draft.id, "session_digest", "episodic", domain, draft.title, draft.body, now, now, now, now + retention * 86400);
            }
            // ── RAM (fix v4.7.1): libera il buffer dopo la persistenza riuscita.
            // Dedup per hash contenuto: un eventuale re-ingest dello stesso messaggio è idempotente.
            buffer.delete(sid);
            logger.info?.("[memory-engine] periodic flush session " + sid + " (" + fresh.length + " new msgs, digest " + (draft ? "ok" : "skip") + ", retention " + retention + "d)");
        }
        const FLUSH_MS = 60_000;
        let disposed = false;
        const flushAll = () => { for (const sid of [...buffer.keys()])
            flushSession(sid); };
        const timer = setInterval(() => {
            try {
                // automatic cleanup: expire session atoms whose TTL has passed
                try {
                    me.__db.prepare("UPDATE atoms SET status='expired', updated_at=unixepoch() WHERE type IN ('session_msg','session_digest') AND status='active' AND ttl IS NOT NULL AND ttl <= unixepoch()").run();
                }
                catch (ttlErr) {
                    logger.warn?.('[memory-engine] TTL UPDATE failed: ' + String(ttlErr));
                }
                flushAll();
            }
            catch (err) {
                logger.warn?.("[memory-engine] periodic flush error: " + String(err?.message ?? err));
            }
        }, FLUSH_MS);
        timer.unref?.();
        // ── Lifecycle (fix v4.7.1): flush finale + cleanup timer a shutdown/reload ──
        const dispose = () => {
            if (disposed)
                return;
            disposed = true;
            try {
                clearInterval(timer);
            }
            catch { /* already cleared */ }
        };
        api.on("gateway_stop", async () => {
            try {
                flushAll();
            }
            catch (err) {
                logger.warn?.("[memory-engine] final flush at gateway_stop error: " + String(err?.message ?? err));
            }
            dispose();
        });
        api.on("session_end", () => {
            // flush immediato alla chiusura di una sessione bufferizzata (non distruttivo)
            try {
                flushAll();
            }
            catch { /* il timer retryerà */ }
        });
        logger.info?.("[memory-engine] v" + VERSION + " registered: " + defs.length + " tools + ingest " + (ingestEnabled ? "on (retention " + retentionDays + "d)" : "off (enable via config ingest.enabled=true)") + " (" + (FLUSH_MS / 1000) + "s)");
    },
});
