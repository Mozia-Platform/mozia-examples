// Writes the chat security qualification results: JUnit for CircleCI, plus a findings JSON and
// Markdown report. Evidence holds status codes, booleans, counts and field names only: never
// tokens, keys, passwords or message bodies.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

export function gate(results) {
  const reasons = [];
  const openHigh = results.filter((r) => r.classification === 'XFAIL' && r.severity === 'High');
  if (openHigh.length) reasons.push(`${openHigh.length} High-severity vulnerabilities reproduce (${[...new Set(openHigh.map((r) => r.finding))].join(', ')})`);
  const other = results.filter((r) => r.classification === 'XFAIL' && r.severity !== 'High');
  if (other.length) reasons.push(`${other.length} other known vulnerabilities reproduce`);
  for (const c of ['FAIL', 'XPASS', 'INCONCLUSIVE']) {
    const n = results.filter((r) => r.classification === c).length;
    if (n) reasons.push(`${n} ${c}`);
  }
  // The gate is never opened by this suite: with nothing outstanding it becomes eligible for a
  // security review, which is a separate, human decision.
  return { status: reasons.length ? 'CLOSED' : 'ELIGIBLE FOR SECURITY REVIEW (still closed until reviewed)', reasons };
}

export function writeReports(dir, meta, results, observations) {
  mkdirSync(dir, { recursive: true });
  const count = (c) => results.filter((r) => r.classification === c).length;
  const summary = Object.fromEntries(['PASS', 'FAIL', 'XFAIL', 'XPASS', 'INCONCLUSIVE'].map((c) => [c, count(c)]));
  const g = gate(results);

  const junitCase = (r) => {
    const name = `${r.id} ${r.title}`;
    const out = `<system-out>${esc(JSON.stringify({ expect: r.expect, finding: r.finding, evidence: r.evidence }))}</system-out>`;
    const body = {
      PASS: '',
      FAIL: `<failure message="${esc(`FAIL: ${r.message}`)}"/>`,
      XPASS: `<failure message="${esc(`XPASS (unexpectedly secure; review ${r.finding}): the documented vulnerability did not reproduce`)}"/>`,
      XFAIL: `<skipped message="${esc(`KNOWN VULNERABILITY ${r.finding} (${r.severity}): ${r.message}`)}"/>`,
      INCONCLUSIVE: `<skipped message="${esc(`INCONCLUSIVE: ${r.message}`)}"/>`,
    }[r.classification];
    return `  <testcase classname="chat-security.${esc(r.group)}" name="${esc(name)}" time="${(r.ms / 1000).toFixed(3)}">${body}${out}</testcase>`;
  };
  writeFileSync(join(dir, 'junit.xml'),
    `<testsuite name="chat-security-qualification (baseline, NOT a release gate)" tests="${results.length}" failures="${summary.FAIL + summary.XPASS}" skipped="${summary.XFAIL + summary.INCONCLUSIVE}">\n${results.map(junitCase).join('\n')}\n</testsuite>\n`);

  writeFileSync(join(dir, 'security-findings.json'), `${JSON.stringify({ ...meta, summary, gate: g, observations, results }, null, 2)}\n`);

  const row = (r) => `| ${r.id} | ${r.classification} | ${r.finding ?? ''} | ${r.severity ?? ''} | ${r.title.replace(/\|/g, '/')} | ${(r.message ?? '').replace(/\|/g, '/')} |`;
  const vulns = results.filter((r) => r.classification === 'XFAIL');
  const md = [
    '# Chat security qualification: Mozia Core baseline',
    '',
    '**This is a qualification result with outstanding vulnerabilities, NOT a secure-chat release gate.**',
    'Every case asserts the TARGET secure behaviour. XFAIL means the target failed as predicted:',
    'the vulnerability reproduced at runtime. An observed exploit is never counted as a pass.',
    '',
    `- Run: ${meta.runId} · Core: ${meta.coreSha} · ${meta.finishedAt}`,
    `- **Secure-chat release gate: ${g.status}**${g.reasons.length ? ` (${g.reasons.join('; ')})` : ''}`,
    `- Results: ${Object.entries(summary).map(([k, v]) => `${k} ${v}`).join(' · ')} (total ${results.length})`,
    `- Registered: ${meta.registered} cases; expected on this baseline: secure ${meta.expectedOnBaseline?.secure ?? 0}, known vulnerable ${meta.expectedOnBaseline?.vulnerable ?? 0}, hypothesis ${meta.expectedOnBaseline?.hypothesis ?? 0}`,
    '',
    `## Known vulnerabilities reproduced at runtime (${vulns.length})`,
    '',
    '| Case | Result | Finding | Severity | Target behaviour | Observed |',
    '|---|---|---|---|---|---|',
    ...vulns.map(row),
    '',
    '## All cases',
    '',
    '| Case | Result | Finding | Severity | Target behaviour | Detail |',
    '|---|---|---|---|---|---|',
    ...results.map(row),
    '',
    '## Observations (not pass/fail)',
    '',
    ...(observations.length ? observations.map((o) => `- ${o}`) : ['- none']),
    '',
    `Request pacing: ${meta.throttle.paced} waits; ${meta.throttle.retried429} throttled requests retried.`,
    '',
  ].join('\n');
  writeFileSync(join(dir, 'security-findings.md'), md);
  return { summary, gate: g };
}
