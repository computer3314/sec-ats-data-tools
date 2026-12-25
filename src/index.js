#!/usr/bin/env node
// Zero-dependency MCP server (stdio, JSON-RPC 2.0) wrapping public SEC EDGAR
// and Greenhouse/Lever/Ashby/Workable job-board APIs. Reuses the only-new
// alert engine logic from the Apify Actors, without any platform dependency.
import readline from 'node:readline';

const UA = 'sec-ats-data-tools (MCP server)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastSecCall = 0;

async function secFetch(url) {
  const wait = Math.max(0, 170 - (Date.now() - lastSecCall));
  if (wait) await sleep(wait);
  lastSecCall = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`SEC ${res.status} for ${url}`);
  return res.json();
}

let tickerMap = null;
async function resolveCik(tickerOrCik) {
  const raw = String(tickerOrCik).trim();
  if (/^\d+$/.test(raw)) return raw.padStart(10, '0');
  if (!tickerMap) {
    const data = await secFetch('https://www.sec.gov/files/company_tickers.json');
    tickerMap = new Map(Object.values(data).map((r) => [r.ticker.toUpperCase(), String(r.cik_str).padStart(10, '0')]));
  }
  const cik = tickerMap.get(raw.toUpperCase());
  if (!cik) throw new Error(`Unknown ticker: ${raw}`);
  return cik;
}

async function secFilings({ tickersOrCiks = ['AAPL'], forms = ['10-K', '10-Q', '8-K'], maxItemsPerCompany = 10 }) {
  const out = [];
  for (const t of tickersOrCiks) {
    const cik = await resolveCik(t);
    const data = await secFetch(`https://data.sec.gov/submissions/CIK${cik}.json`);
    const r = data.filings.recent;
    let count = 0;
    for (let i = 0; i < r.form.length && count < maxItemsPerCompany; i++) {
      if (!forms.includes(r.form[i])) continue;
      const acc = r.accessionNumber[i].replace(/-/g, '');
      out.push({
        ticker: data.tickers?.[0] || t, cik, companyName: data.name,
        formType: r.form[i], filedAt: r.filingDate[i], accessionNumber: r.accessionNumber[i],
        primaryDocumentUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc}/${r.primaryDocument[i]}`,
      });
      count++;
    }
  }
  return out;
}

const ATS = {
  greenhouse: async (slug) => {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
    if (!res.ok) throw new Error(`Greenhouse ${res.status}`);
    const { jobs } = await res.json();
    return jobs.map((j) => ({ title: j.title, company: slug, ats: 'greenhouse', location: j.location?.name || null, url: j.absolute_url, updatedAt: j.updated_at }));
  },
  lever: async (slug) => {
    const res = await fetch(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    if (!res.ok) throw new Error(`Lever ${res.status}`);
    const jobs = await res.json();
    return jobs.map((j) => ({ title: j.text, company: slug, ats: 'lever', location: j.categories?.location || null, url: j.hostedUrl, updatedAt: new Date(j.createdAt).toISOString() }));
  },
  ashby: async (slug) => {
    const res = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    if (!res.ok) throw new Error(`Ashby ${res.status}`);
    const { jobs } = await res.json();
    return jobs.map((j) => ({ title: j.title, company: slug, ats: 'ashby', location: j.location || null, url: j.jobUrl, updatedAt: j.publishedAt }));
  },
  workable: async (slug) => {
    const res = await fetch(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
    if (!res.ok) throw new Error(`Workable ${res.status}`);
    const { jobs } = await res.json();
    return jobs.map((j) => ({ title: j.title, company: slug, ats: 'workable', location: [j.city, j.country].filter(Boolean).join(', ') || null, url: j.url, updatedAt: j.published_on }));
  },
};

async function atsJobs({ companies = [{ slug: 'discord', ats: 'greenhouse' }], maxItemsPerCompany = 20 }) {
  const out = [];
  for (const c of companies) {
    const fn = ATS[c.ats];
    if (!fn) throw new Error(`Unsupported ats: ${c.ats} (greenhouse|lever|ashby|workable)`);
    out.push(...(await fn(c.slug)).slice(0, maxItemsPerCompany));
  }
  return out;
}

const TOOLS = [
  {
    name: 'sec_filings',
    description: 'Latest SEC EDGAR filings (10-K/10-Q/8-K by default) for tickers or CIKs, from official public APIs. Returns form, filed date, accession number and direct sec.gov document URL.',
    inputSchema: { type: 'object', properties: {
      tickersOrCiks: { type: 'array', items: { type: 'string' }, description: 'Tickers or CIK numbers, e.g. ["AAPL","MSFT"]' },
      forms: { type: 'array', items: { type: 'string' } },
      maxItemsPerCompany: { type: 'number' },
    } },
  },
  {
    name: 'ats_jobs',
    description: 'Current job postings from Greenhouse, Lever, Ashby or Workable public job boards, unified schema (title, company, ats, location, url, updatedAt).',
    inputSchema: { type: 'object', properties: {
      companies: { type: 'array', items: { type: 'object', properties: { slug: { type: 'string' }, ats: { type: 'string' } }, required: ['slug', 'ats'] } },
      maxItemsPerCompany: { type: 'number' },
    } },
  },
];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code, message } }) + '\n');
  try {
    if (msg.method === 'initialize') {
      reply({ protocolVersion: msg.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'sec-ats-data-tools', version: '0.1.0' } });
    } else if (msg.method === 'notifications/initialized') {
      // no reply
    } else if (msg.method === 'tools/list') {
      reply({ tools: TOOLS });
    } else if (msg.method === 'tools/call') {
      const { name, arguments: args = {} } = msg.params;
      const data = name === 'sec_filings' ? await secFilings(args) : name === 'ats_jobs' ? await atsJobs(args) : null;
      if (data === null) return fail(-32602, `Unknown tool: ${name}`);
      reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
    } else if (msg.id !== undefined) {
      fail(-32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    if (msg.id !== undefined) fail(-32000, String(e.message || e));
  }
});
