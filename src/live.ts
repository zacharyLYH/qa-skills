import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pruneInflight } from "./inflight.ts";
import type { JobQueue, Role } from "./types.ts";
import { isoNow } from "./util.ts";

export interface LiveEventInput {
  job?: string;
  role?: Role;
  kind: string;
  text: string;
}

export interface LiveEvent extends LiveEventInput {
  seq: number;
  at: string;
}

export interface LiveKillResult {
  ok: boolean;
  killed_agents: Array<{ pid: number; job: string; role: Role }>;
  killed_loop: { pid: number; run_id: string } | null;
}

export interface LivePage {
  url: string;
  publish: (event: LiveEventInput) => void;
  close: () => Promise<void>;
}

export interface LivePageOptions {
  root: string;
  getQueue: () => JobQueue;
  onKill: (job?: string) => Promise<LiveKillResult>;
}

const MAX_EVENTS = 500;
const MAX_EVENT_TEXT = 8_000;
const MAX_BODY_BYTES = 64 * 1024;

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function headerValue(request: IncomingMessage, name: string): string {
  const value = request.headers[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function pageHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>QA live</title>
  <style>
    :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, sans-serif; }
    body { margin: 0; padding: 16px; background: #101319; color: #e7e9ee; }
    header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: baseline; margin-bottom: 16px; }
    h1 { font-size: 20px; margin: 0; }
    .muted { color: #9aa3b2; font-size: 13px; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #2a3242; }
    .pill.running { background: #1f5f8b; }
    .pill.halted { background: #8b2d2d; }
    .pill.completed { background: #22663d; }
    .jobs { display: grid; gap: 12px; }
    .job { border: 1px solid #2a3242; border-radius: 10px; padding: 12px; background: #161b24; }
    .job-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
    .job-name { font-size: 16px; font-weight: 700; }
    .job-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 4px 12px; margin: 8px 0; font-size: 12px; color: #b8c0cf; }
    .agents { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
    .agent { font-size: 12px; padding: 2px 6px; border-radius: 4px; background: #222b39; }
    .log { white-space: pre-wrap; word-break: break-word; font: 12px/1.45 ui-monospace, monospace; background: #0c0f14; border-radius: 6px; padding: 8px; max-height: 250px; overflow: auto; margin: 8px 0 0; }
    button { font: inherit; font-size: 12px; padding: 5px 10px; border-radius: 6px; border: 1px solid #b14a4a; background: #3a1c1c; color: #ffd9d9; cursor: pointer; }
    button:disabled { opacity: .45; cursor: default; }
  </style>
</head>
<body>
  <header>
    <h1>QA live</h1>
    <span id="run" class="muted">connecting...</span>
    <span id="status" class="pill">?</span>
    <span id="halt" class="muted"></span>
    <span id="updated" class="muted"></span>
  </header>
  <main class="jobs" id="jobs"></main>
  <p class="muted" id="message"></p>
  <script>
    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function render(state) {
      const queue = state.queue;
      document.getElementById('run').textContent = queue.repo_name + ' / ' + queue.run_id + ' / ' + queue.user_branch;
      const status = document.getElementById('status');
      status.textContent = queue.status;
      status.className = 'pill ' + queue.status;
      document.getElementById('halt').textContent = queue.halt_reason ? 'halt: ' + queue.halt_reason : '';
      document.getElementById('updated').textContent = 'updated ' + new Date().toLocaleTimeString();
      const jobs = document.getElementById('jobs');
      jobs.replaceChildren();
      for (const job of queue.jobs) {
        const agents = state.inflight.agents.filter(function (agent) { return agent.job === job.name; });
        const events = state.events.filter(function (event) { return event.job === job.name; }).slice(-60);
        const card = el('section', 'job');
        const head = el('div', 'job-head');
        const title = el('div');
        title.append(el('span', 'job-name', job.name), el('span', 'muted', '  ' + job.description));
        head.append(title);
        if (agents.length > 0) {
          const button = el('button', '', 'Kill job');
          button.type = 'button';
          button.onclick = async function () {
            button.disabled = true;
            button.textContent = 'Killing...';
            try {
              await fetch('/api/kill', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ job: job.name })
              });
              poll();
            } catch (error) {
              document.getElementById('message').textContent = 'Kill failed: ' + error;
              button.disabled = false;
              button.textContent = 'Kill job';
            }
          };
          head.append(button);
        }
        card.append(head);
        const meta = el('div', 'job-meta');
        meta.append(
          el('span', '', 'phase: ' + job.phase),
          el('span', '', 'round: ' + job.round),
          el('span', '', 'commit: ' + (job.commit ? job.commit.slice(0, 7) : '-')),
          el('span', '', 'critic: ' + (job.qa_session_id || '-')),
          el('span', '', 'writer: ' + (job.writer_session_id || '-')),
          el('span', '', 'worktree: ' + job.worktree)
        );
        card.append(meta);
        const agentRow = el('div', 'agents');
        if (agents.length === 0) agentRow.append(el('span', 'muted', 'no live worker'));
        for (const agent of agents) {
          agentRow.append(el('span', 'agent', agent.role + ' / ' + agent.harness + ' / pid ' + agent.pid));
        }
        card.append(agentRow);
        const log = el('pre', 'log');
        log.textContent = events.map(function (event) {
          return '[' + event.at.slice(11, 19) + '] ' + event.kind + ': ' + event.text;
        }).join('\\n') || 'no messages yet';
        card.append(log);
        jobs.append(card);
      }
    }
    async function poll() {
      try {
        const response = await fetch('/api/state', { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        render(await response.json());
        document.getElementById('message').textContent = '';
      } catch (error) {
        document.getElementById('message').textContent = 'Connection lost (run may have ended): ' + error;
      }
      setTimeout(poll, 1000);
    }
    poll();
  </script>
</body>
</html>`;
}

export async function startLivePage(options: LivePageOptions): Promise<LivePage> {
  const events: LiveEvent[] = [];
  let seq = 0;
  let port = 0;

  const publish = (event: LiveEventInput): void => {
    const text = event.text.length > MAX_EVENT_TEXT ? event.text.slice(-MAX_EVENT_TEXT) : event.text;
    seq += 1;
    events.push({ ...event, text, seq, at: isoNow() });
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? "GET";
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    if (!allowedHosts.has(headerValue(request, "host").toLowerCase())) {
      sendJson(response, 403, { error: "forbidden host" });
      return;
    }
    if (method === "GET" && path === "/") {
      const html = pageHtml();
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(html),
      });
      response.end(html);
      return;
    }
    if (method === "GET" && path === "/api/state") {
      sendJson(response, 200, {
        queue: options.getQueue(),
        inflight: pruneInflight(options.root),
        events,
      });
      return;
    }
    if (method === "POST" && path === "/api/kill") {
      const origin = headerValue(request, "origin").toLowerCase();
      const fetchSite = headerValue(request, "sec-fetch-site").toLowerCase();
      const contentType = headerValue(request, "content-type").toLowerCase();
      if (origin && !allowedOrigins.has(origin)) {
        sendJson(response, 403, { ok: false, error: "forbidden origin" });
        return;
      }
      if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
        sendJson(response, 403, { ok: false, error: "forbidden site" });
        return;
      }
      if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
        sendJson(response, 415, { ok: false, error: "content-type must be application/json" });
        return;
      }
      try {
        const raw = await readBody(request);
        let job: string | undefined;
        if (raw.trim().length > 0) {
          const parsed = JSON.parse(raw) as { job?: unknown };
          if (typeof parsed.job === "string" && parsed.job.length > 0) job = parsed.job;
        }
        const result = await options.onKill(job);
        sendJson(response, 200, result);
      } catch (error) {
        sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    sendJson(response, 404, { error: "not found" });
  };

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      } else {
        response.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      port = (server.address() as AddressInfo).port;
      resolve();
    });
  });

  return {
    url: `http://127.0.0.1:${port}`,
    publish,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
    },
  };
}
