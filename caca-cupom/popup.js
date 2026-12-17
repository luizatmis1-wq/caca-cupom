const MAX_TESTS = 8; // por clique, para não sobrecarregar a loja
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const money = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const cleanHost = s => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^(www|m|checkout|carrinho|cart|secure)\./, '');

let tab, host, store, coupons = [], hasField = false, busy = false;

const run = async (func, ...args) =>
  (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args }))[0].result;

const save = () => chrome.storage.local.set({ ['loja:' + store]: coupons });
async function load(name) {
  const key = 'loja:' + name;
  return (await chrome.storage.local.get(key))[key] || [];
}

function merge(items) {
  for (const i of items) if (!coupons.some(c => c.code === i.code)) coupons.push({ ...i, status: 'novo' });
}

function render() {
  const order = { ativo: 0, novo: 1, incerto: 1, invalido: 2 };
  const sorted = [...coupons].sort((a, b) => order[a.status] - order[b.status] || (b.saved || 0) - (a.saved || 0));
  $('list').replaceChildren(...sorted.map(c => {
    const li = document.createElement('li');
    li.className = c.status;
    const info = document.createElement('div');
    info.className = 'info';
    const code = document.createElement('div');
    code.className = 'code';
    code.textContent = c.code;
    const status = document.createElement('div');
    status.className = 'status';
    const day = c.testedAt ? ' em ' + new Date(c.testedAt).toLocaleDateString('pt-BR') : '';
    status.textContent = {
      ativo: (c.saved ? `Ativo, economiza ${money(c.saved)}` : 'Ativo') + day,
      invalido: 'Não funcionou' + day,
      incerto: 'Resultado incerto, confira no site',
      novo: `Não testado, encontrado ${c.source}`
    }[c.status];
    info.append(code, status);
    const copy = document.createElement('button');
    copy.textContent = 'Copiar';
    copy.onclick = async () => { await navigator.clipboard.writeText(c.code); copy.textContent = 'Copiado'; };
    const del = document.createElement('button');
    del.textContent = '×';
    del.setAttribute('aria-label', 'Apagar ' + c.code);
    del.disabled = busy;
    del.onclick = async () => { coupons = coupons.filter(x => x !== c); await save(); render(); };
    li.append(info, copy, del);
    return li;
  }));
  $('test').disabled = busy || !hasField || !coupons.length;
  $('store').disabled = busy;
}

function summary() {
  const n = coupons.length;
  if (!n) return 'Nenhum cupom encontrado aqui. Busque na web ou adicione um código.';
  const found = n === 1 ? '1 cupom na lista.' : `${n} cupons na lista.`;
  if (host !== store) return `${found} Volte ao carrinho de ${store} para testar.`;
  return hasField ? `${found} Clique em testar para ver quais funcionam.`
    : `${found} Para testar, abra o carrinho e deixe o campo de cupom visível.`;
}

// A página pode recarregar depois de "aplicar"; nesse caso a leitura falha e tentamos de novo.
async function read() {
  for (let i = 0; i < 16; i++) {
    try { const s = await run(cartAction, 'read', ''); if (s) return s; } catch { /* navegando */ }
    await sleep(500);
  }
  throw new Error('A página parou de responder.');
}

async function testOne(code) {
  const before = await read();
  const applied = await run(cartAction, 'apply', code);
  if (!applied.ok) return { stop: 'Não encontrei o campo ou o botão de aplicar cupom.' };
  let now = before;
  for (let i = 0; i < 14; i++) {
    await sleep(500);
    now = await read();
    if (now.robot && !before.robot) return { stop: 'A loja pediu verificação de robô. Parei o teste.' };
    if (before.total !== null && now.total !== null && now.total < before.total) return { status: 'ativo', saved: before.total - now.total };
    if (now.errors.some(e => !before.errors.includes(e))) return { status: 'invalido' };
  }
  if (now.successes.some(s => !before.successes.includes(s))) return { status: 'ativo', saved: 0 };
  return { status: now.errors.length ? 'invalido' : 'incerto' };
}

async function testAll() {
  busy = true;
  render();
  let message = '';
  const age = c => c.testedAt || 0;
  const queue = [...coupons].sort((a, b) => age(a) - age(b)).slice(0, MAX_TESTS);
  try {
    for (const [i, c] of queue.entries()) {
      $('msg').textContent = `Testando ${c.code} (${i + 1} de ${queue.length}). Deixe esta janela aberta.`;
      const r = await testOne(c.code);
      if (r.stop) { message = r.stop; break; }
      Object.assign(c, { status: r.status, saved: r.saved || 0, testedAt: Date.now() });
      await save();
      render();
      if (r.status === 'ativo' && i < queue.length - 1) {
        const removed = await run(cartAction, 'remove', '');
        if (!removed.ok) { message = `${c.code} funcionou e ficou aplicado. Para testar os outros, remova-o no site.`; break; }
        await sleep(2000);
      }
      await sleep(1500);
    }
  } catch (e) {
    message = e.message || 'O teste foi interrompido.';
  }
  busy = false;
  const ok = coupons.filter(c => c.status === 'ativo').length;
  const left = coupons.filter(c => !c.testedAt).length;
  $('msg').textContent = message || (ok === 0 ? 'Nenhum cupom ativo entre os testados.' : ok === 1 ? '1 cupom ativo.' : `${ok} cupons ativos.`) +
    (left ? ` Faltam ${left}: clique em testar de novo.` : '');
  render();
}

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https?:/.test(tab.url || '')) {
    $('msg').textContent = 'Abra uma loja e clique na extensão de novo.';
    $('add').hidden = $('web').hidden = $('store').disabled = true;
    return;
  }
  host = cleanHost(tab.url);
  // Se a busca na web começou em uma loja há pouco, os códigos achados em outro site vão para ela.
  const { busca } = await chrome.storage.local.get('busca');
  const known = (await load(host)).length > 0;
  store = busca && Date.now() - busca.at < 30 * 60000 && !known ? busca.store : host;
  $('store').value = store;
  coupons = await load(store);
  try {
    const [items, cart] = await Promise.all([run(scanPage, host === store), run(cartAction, 'read', '')]);
    hasField = host === store && cart.field;
    merge(items);
    if (items.length) await save();
    $('msg').textContent = summary();
  } catch {
    $('msg').textContent = 'O Chrome não permite ler esta página.';
  }
  render();
}

$('store').onchange = async () => {
  const next = cleanHost($('store').value) || host;
  const here = coupons.filter(c => c.source === 'nesta página' && c.status === 'novo');
  store = next;
  $('store').value = store;
  coupons = await load(store);
  merge(here);
  await save();
  if (host !== store) hasField = false;
  $('msg').textContent = summary();
  render();
};
$('add').onsubmit = async e => {
  e.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  if (!code || busy) return;
  merge([{ code, source: 'por você' }]);
  $('code').value = '';
  await save();
  $('msg').textContent = summary();
  render();
};
$('web').onclick = async () => {
  await chrome.storage.local.set({ busca: { store, at: Date.now() } });
  chrome.tabs.create({ url: 'https://www.google.com/search?q=' + encodeURIComponent('cupom de desconto ' + store) });
};
$('test').onclick = testAll;
init();
