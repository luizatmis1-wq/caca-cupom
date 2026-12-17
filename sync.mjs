// Busca os cupons da Lomadee e grava site/cupons.json. Node 20+, sem dependências.
import { access, mkdir, writeFile } from 'node:fs/promises';

const KEY = process.env.LOMADEE_KEY;
const API = process.env.LOMADEE_URL || 'https://api.lomadee.com.br';
const CHANNEL = (process.env.LOMADEE_CANAL || '').trim().toLowerCase(); // nome ou id; vazio usa o primeiro com link
const OUT = new URL('./site/cupons.json', import.meta.url);
const PAUSE = Number(process.env.PAUSA_MS ?? 1100); // a API aceita 60 chamadas por minuto
const SHARED = new Set(['lojaintegrada.com.br', 'myshopify.com', 'lojavirtualnuvem.com.br', 'instagram.com', 'lomadee.com', 'lomadee.com.br']);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!KEY) {
  // Sem chave, publica só o site. Se já houver uma lista, ela é mantida.
  await access(OUT).catch(() => writeFile(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), stores: {} })));
  console.log('::warning::Site publicado sem cupons novos. Falta o segredo LOMADEE_KEY em Settings > Secrets and variables > Actions.');
  process.exit(0);
}

// Mesma regra da extensão: www.loja.com.br e m.loja.com.br viram loja.com.br
function baseDomain(address) {
  const host = String(address || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#:].*$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return '';
  const parts = host.split('.');
  const two = parts.length > 2 && /^[a-z]{2}$/.test(parts.at(-1)) && /^(com|net|org|co|eco|app|art|ind)$/.test(parts.at(-2));
  return parts.slice(two ? -3 : -2).join('.');
}

async function get(path, params) {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  for (let attempt = 1; ; attempt++) {
    await sleep(PAUSE);
    let r;
    try {
      r = await fetch(url, { headers: { 'x-api-key': KEY }, signal: AbortSignal.timeout(60000) });
    } catch (e) {
      if (attempt >= 4) throw new Error(`Sem resposta de ${path}: ${e.message}`);
      continue;
    }
    if (r.ok) return r.json();
    if (r.status === 401) throw new Error('A Lomadee recusou a chave (401). Confira o segredo LOMADEE_KEY e a validade.');
    if (r.status === 403) throw new Error(`A chave não tem permissão para ${path} (403). Marque brands:read e campaigns:read.`);
    if ((r.status === 429 || r.status >= 500) && attempt < 4) {
      await sleep(Math.min(Number(r.headers.get('retry-after')) || 5 * attempt, 60) * 1000);
      continue;
    }
    throw new Error(`Erro ${r.status} em ${path}`);
  }
}

async function all(path, params = {}) {
  const items = [];
  for (let page = 1; page <= 200; page++) {
    const body = await get(path, { ...params, page, limit: 20 });
    const data = [].concat(body.data ?? []);
    items.push(...data);
    const pages = (body.meta ?? body.pagination)?.totalPages;
    if (!data.length || (pages ? page >= pages : data.length < 20)) break;
  }
  return items;
}

function linkOf(channels) {
  const list = (channels || []).filter(c => !CHANNEL || [c.id, c.name].some(v => String(v || '').toLowerCase() === CHANNEL));
  for (const c of list) {
    for (const u of c.shortUrls || []) {
      const link = typeof u === 'string' ? u : u?.shortUrl || u?.url;
      if (/^https:\/\//.test(link || '')) return link;
    }
  }
  return null;
}

// Data no horário de Brasília, no formato AAAA-MM-DD.
const day = iso => iso && !isNaN(new Date(iso)) ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }) : '';

const brands = new Map((await all('/affiliate/brands')).map(b => [b.id, b]));
const campaigns = await all('/affiliate/campaigns', { types: 'GenericCoupon', status: 'onTime' });

const stores = {};
const skipped = { 'sem código': 0, 'sem marca ou site': 0, 'sem link (canal não aprovado?)': 0, vencido: 0 };
const now = Date.now();
let count = 0;
for (const c of campaigns) {
  const code = String(c.code || '').trim();
  const end = c.period?.endAt;
  const brand = brands.get(c.organizationId);
  const domain = baseDomain(brand?.site);
  const link = linkOf(c.channels);
  if (!/^[\w-]{2,30}$/.test(code)) { skipped['sem código']++; continue; }
  if (end && new Date(end) < now) { skipped.vencido++; continue; }
  if (!domain || SHARED.has(domain)) { skipped['sem marca ou site']++; continue; }
  if (!link) { skipped['sem link (canal não aprovado?)']++; continue; }
  const store = stores[domain] ??= { name: brand.name, coupons: [] };
  if (store.coupons.some(x => x.code === code)) continue;
  store.coupons.push({ code, title: String(c.name || '').slice(0, 120), until: day(end), link });
  count++;
}

await mkdir(new URL('./site/', import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), stores }));
console.log(`${brands.size} marcas lidas. ${count} cupons de ${Object.keys(stores).length} lojas publicados.`);
for (const [why, n] of Object.entries(skipped)) if (n) console.log(`Ignorados, ${why}: ${n}`);
if (!count) console.log('::warning::Nenhum cupom publicado. Confira se o canal está ativo e aprovado pelas marcas.');
