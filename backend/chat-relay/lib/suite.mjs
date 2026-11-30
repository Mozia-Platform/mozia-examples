// A small runner for the relay suites (contract.mjs, security.mjs) against a REAL Core and a
// running relay. Every case asserts the target behaviour: PASS or FAIL, nothing in between.
// The reports carry status codes, booleans, counts and ids only: never tokens, keys or message
// bodies. A green run does NOT open the Secure Chat gate (see README.md).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEnvFile } from './config.mjs';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The chat app's public values and the relay URL, from provisioning. */
export function chatEnv() {
  const env = { ...loadEnvFile(join(BACKEND, '.generated', 'chat-public.env')), ...process.env };
  const need = (k) => env[k] || (() => { throw new Error(`missing ${k}: run npm run provision:chat-app`); })();
  return {
    app: { serverURL: need('MOZIA_PUBLIC_SERVER_URL'), id: Number(need('MOZIA_PUBLIC_APP_ID')), clientKey: need('MOZIA_PUBLIC_CLIENT_KEY') },
    cols: { conversations: Number(need('MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID')), messages: Number(need('MOZIA_PUBLIC_MESSAGES_COLLECTION_ID')) },
    relayURL: (env.CHAT_RELAY_URL || need('MOZIA_PUBLIC_CHAT_RELAY_URL')).replace(/\/+$/, ''),
    reverb: { key: env.MOZIA_REVERB_KEY, host: env.MOZIA_REVERB_HOST, port: Number(env.MOZIA_REVERB_PORT) },
  };
}

/** Raw relay call: { status, json, retryAfter }. */
export async function relay(baseURL, method, path, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseURL}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, retryAfter: Number(res.headers.get('Retry-After') ?? 0) };
}

export class Failure extends Error {}
/** Asserts the target behaviour. */
export function expect(condition, message) {
  if (!condition) throw new Failure(message);
}

export function createSuite(name, title) {
  const cases = [];
  return {
    tcase(id, group, caseTitle, fn) { cases.push({ id, group, title: caseTitle, fn }); },
    async run(outDir) {
      const results = [];
      for (const c of cases) {
        const evidence = {};
        const t0 = Date.now();
        let classification = 'PASS';
        let message = '';
        try {
          await c.fn(evidence);
        } catch (error) {
          classification = 'FAIL';
          message = error instanceof Failure ? error.message : `harness or environment error: ${error.message}`;
        }
        results.push({ id: c.id, group: c.group, title: c.title, classification, message, evidence, ms: Date.now() - t0 });
        console.log(`${classification.padEnd(4)} ${c.id} ${c.title}${message ? `: ${message}` : ''}`);
      }
      write(outDir, name, title, results);
      const failed = results.filter((r) => r.classification === 'FAIL').length;
      console.log(`${name}: ${results.length - failed} PASS, ${failed} FAIL. The Secure Chat gate stays CLOSED (a separate security review decides).`);
      return failed === 0;
    },
  };
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

function write(outDir, name, title, results) {
  mkdirSync(outDir, { recursive: true });
  const failed = results.filter((r) => r.classification === 'FAIL');
  const junit = results.map((r) => {
    const failure = r.classification === 'FAIL' ? `<failure message="${esc(r.message)}"/>` : '';
    // Evidence as properties, so CircleCI counts passing cases as passed.
    const props = `<properties><property name="evidence" value="${esc(JSON.stringify(r.evidence))}"/></properties>`;
    return `  <testcase classname="${esc(`${name}.${r.group}`)}" name="${esc(`${r.id} ${r.title}`)}" time="${(r.ms / 1000).toFixed(3)}">${props}${failure}</testcase>`;
  }).join('\n');
  writeFileSync(join(outDir, 'junit.xml'), `<testsuite name="${esc(title)}" tests="${results.length}" failures="${failed.length}">\n${junit}\n</testsuite>\n`);
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify({ suite: name, gate: 'CLOSED', finishedAt: new Date().toISOString(), results }, null, 2)}\n`);
  const md = [
    `# ${title}`,
    '',
    '**The Secure Chat gate stays CLOSED.** A green run is evidence for a separate security review; it opens nothing.',
    '',
    `PASS ${results.length - failed.length} · FAIL ${failed.length}`,
    '',
    '| Case | Result | Target behaviour | Detail |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.classification} | ${r.title.replace(/\|/g, '/')} | ${r.message.replace(/\|/g, '/')} |`),
    '',
  ].join('\n');
  writeFileSync(join(outDir, 'results.md'), md);
}

