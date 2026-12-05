/**
 * v4.7.1 — ingest pipeline tests (config access, hook payloads, persistence, RAM release).
 * Simula l'API del Plugin SDK 2026.12: pluginConfig separato da config (globale gateway).
 */
import { describe, expect, it, beforeAll } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import pluginEntry from "./entry.js";

describe("memory-engine-ts ingest (v4.7.1)", () => {
  const registered: any[] = [];
  const hooks: Record<string, Function[]> = {};
  let dbPath: string;
  const logs: string[] = [];
  const logger = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: () => {} };

  beforeAll(() => {
    dbPath = join(mkdtempSync(join(tmpdir(), "me-ingest-")), "memory.db");
    process.env.MEMORY_DB_PATH = dbPath;
    // schema iniziale (come installazioni reali: schema.sql del Memory Engine)
    const schema = readFileSync(join(process.cwd(), "../schema.sql"), "utf8");
    new DatabaseSync(dbPath).exec(schema);
    const api = {
      registerTool: (t: any) => registered.push(t?.name ?? "?"),
      on: (name: string, fn: Function) => { (hooks[name] ??= []).push(fn); },
      logger,
      // SDK 2026.12: config = intera config gateway, pluginConfig = config del plugin
      config: { channels: {}, plugins: { entries: { "memory-engine": { config: { ingest: { enabled: true, retention_days: 60 } } } } } },
      pluginConfig: { ingest: { enabled: true, retention_days: 60 } },
    };
    (pluginEntry as any).register(api);
  });

  const fire = (name: string, event?: any, ctx?: any) => { for (const fn of hooks[name] ?? []) fn(event, ctx); };

  it("legge ingest da pluginConfig (non da api.config)", () => {
    expect(logs.some((l) => l.includes("ingest on (retention 60d)"))).toBe(true);
  });

  it("acquisisce message_received (payload SDK 2026.12: content + sessionKey nel ctx)", async () => {
    fire("message_received", { content: "test ingresso utente", messageId: "m1" }, { sessionKey: "agent:main:webchat:abc123" });
    await new Promise((r) => setTimeout(r, 100));
    const db = new DatabaseSync(dbPath) as any;
    // flush non ancora avvenuto (timer 60s): nessun atom, ma nessun errore
    expect(logs.some((l) => l.includes("message_received hook error"))).toBe(false);
    db.close();
  });

  it("acquisisce agent_end (messages[] con role assistant) e persiste dopo gateway_stop", () => {
    fire("agent_end", {
      messages: [
        { role: "user", content: "test ingresso utente" },
        { role: "assistant", content: [{ type: "text", text: "risposta assistente di test" }] },
      ],
      success: true, durationMs: 42,
    }, { sessionKey: "agent:main:webchat:abc123" });
    fire("gateway_stop");
    const db = new DatabaseSync(dbPath) as any;
    const msgs = db.prepare("SELECT * FROM atoms WHERE type='session_msg' AND status='active'").all() as any[];
    expect(msgs.length).toBe(2); // user + assistant
    const digests = db.prepare("SELECT * FROM atoms WHERE type='session_digest' AND status='active'").all() as any[];
    expect(digests.length).toBe(1);
    // dominio = sessionKey verbatim (compatibile con memory_recall_session)
    expect(msgs.every((m) => m.domain === "session/agent:main:webchat:abc123")).toBe(true);
    // retention: config esplicita (60d) vince su plugin_settings e sul default 7
    const ttl = Number(msgs[0].ttl);
    const created = Number(msgs[0].created_at);
    expect(ttl - created).toBeGreaterThanOrEqual(59 * 86400);
    expect(ttl - created).toBeLessThanOrEqual(61 * 86400);
    db.close();
  });

  it("non converge sessioni diverse su 'unknown' (sessionKey senza separatori)", () => {
    fire("message_received", { content: "seconda sessione" }, { sessionKey: "agent:main:webchat:def456" });
    fire("message_received", { content: "terza sessione" }, { sessionKey: "agent:alt:webchat:abc123" });
    fire("gateway_stop");
    const db = new DatabaseSync(dbPath) as any;
    const domains = (db.prepare("SELECT DISTINCT domain FROM atoms WHERE type='session_msg'").all() as any[]).map((r) => r.domain);
    expect(domains).toContain("session/agent:main:webchat:abc123");
    expect(domains).toContain("session/agent:main:webchat:def456");
    expect(domains).toContain("session/agent:alt:webchat:abc123");
    expect(domains).not.toContain("session/unknown");
    db.close();
  });

  it("registra 52 tools memory_*", () => {
    expect(registered.length).toBe(52);
  });
});
