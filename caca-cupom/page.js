// Funções injetadas na página. Cada uma precisa ser autossuficiente.

// Procura códigos de cupom na página atual e, se pedido, na página inicial da loja.
async function scanPage(includeHome) {
  const STOP = new Set(('PARA COM SEM VALE VALIDO VÁLIDO DESCONTO DESCONTOS PROMOCIONAL PROMO CUPOM CUPONS CODIGO ' +
    'CÓDIGO AQUI AGORA GANHE APROVEITE PRIMEIRA COMPRA COMPRAS TODO TODOS TODA SITE FRETE GRATIS GRÁTIS OFERTA ' +
    'OFERTAS APLICAR APLICADO ADICIONAR COPIAR PEGAR USAR RESGATAR INSERIR DIGITE DIGITAR EXCLUSIVO ATIVO ' +
    'EXPIRADO NOVO MAIS LOJA APP HOJE BARRAS SEGURANÇA POSTAL PRODUTO CODE COUPON HERE YOUR').split(' '));
  const found = new Map();
  const add = (raw, where) => {
    const code = (raw || '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{3,19}$/.test(code) || STOP.has(code) || /^\d+$/.test(code)) return;
    if (!found.has(code)) found.set(code, where);
  };
  const fromText = (text, where) => {
    // A palavra-chave aceita qualquer caixa; o código precisa estar em maiúsculas.
    const re = /(?:[Cc]upom|CUPOM|[Cc]ódigo promocional|CÓDIGO PROMOCIONAL|[Cc]oupon|COUPON|[Vv]oucher|VOUCHER)(?:\s+(?:de desconto|DE DESCONTO|promocional|PROMOCIONAL|code|CODE))?\s*[:\-–]?\s*["“'‘]?([A-Z0-9][A-Z0-9_-]{3,19})(?![A-Za-zÀ-ú0-9])/g;
    for (const m of text.matchAll(re)) add(m[1], where);
  };
  const fromDoc = (doc, text, where) => {
    fromText(text, where);
    doc.querySelectorAll('img[alt]').forEach(i => fromText(i.alt, where));
    doc.querySelectorAll('[data-coupon],[data-coupon-code],[data-cupom],[data-clipboard-text]').forEach(e => {
      for (const a of ['data-coupon', 'data-coupon-code', 'data-cupom', 'data-clipboard-text']) add(e.getAttribute(a), where);
    });
  };

  fromDoc(document, document.body ? document.body.innerText : '', 'nesta página');
  if (includeHome && location.pathname !== '/') {
    try {
      const r = await fetch('/', { signal: AbortSignal.timeout(6000) });
      if (r.ok) {
        const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
        doc.querySelectorAll('script,style,noscript').forEach(e => e.remove());
        fromDoc(doc, doc.body.textContent, 'na página inicial');
      }
    } catch { /* a página inicial é só um extra */ }
  }
  return [...found].slice(0, 30).map(([code, source]) => ({ code, source }));
}

// Ações no carrinho: 'read' lê o estado, 'apply' aplica um código, 'remove' retira o cupom.
function cartAction(action, code) {
  const visible = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const textOf = e => (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').trim();
  const buttons = root => [...root.querySelectorAll('button,[role=button],input[type=submit],input[type=button],a')].filter(visible);

  const field = [...document.querySelectorAll('input')].find(i => {
    if (!visible(i) || !['text', 'search', ''].includes(i.getAttribute('type') || '')) return false;
    const hint = [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), ...[...(i.labels || [])].map(l => l.innerText)].join(' ');
    return /cupom|cupon|coupon|voucher|promo|desconto|discount/i.test(hint);
  });

  if (action === 'apply') {
    if (!field) return { ok: false };
    let root = field.form || field.parentElement, button;
    for (let i = 0; i < 5 && root && root !== document.body && !button; i++, root = root.parentElement) {
      button = buttons(root).find(b => /^(aplicar|adicionar|usar|validar|inserir|ativar|ok|apply)(\s+(o\s+)?(cupom|c[oó]digo|desconto|coupon))?$/i.test(textOf(b)));
    }
    if (!button) return { ok: false };
    field.focus();
    // Passa pelo setter nativo para que lojas em React/Vue percebam a mudança.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, code);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    setTimeout(() => button.click(), 300);
    return { ok: true };
  }

  if (action === 'remove') {
    // Exige a palavra "cupom" no botão para nunca remover um produto por engano.
    const b = buttons(document).find(x => /^(remover|excluir|retirar|remove)\s+(o\s+)?(cupom|coupon)/i.test(textOf(x)) ||
      /^(remover|excluir|retirar|remove)\s+(o\s+)?(cupom|coupon)/i.test(x.getAttribute('aria-label') || ''));
    if (b) setTimeout(() => b.click(), 100);
    return { ok: !!b };
  }

  let total = null;
  for (const e of document.querySelectorAll('body *')) {
    const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim();
    if (!/^(valor )?total\b/i.test(own) || /desconto|itens|produtos|frete/i.test(own) || !visible(e)) continue;
    let box = e;
    for (let i = 0; i < 4 && box && box !== document.body; i++, box = box.parentElement) {
      const text = box.innerText || '';
      const at = text.search(/(^|\n|\s)(valor )?total\b/i);
      const m = text.slice(Math.max(at, 0)).match(/R\$\s*([\d.]+,\d{2})/);
      if (m) { total = Math.round(parseFloat(m[1].replace(/\./g, '').replace(',', '.')) * 100); break; }
    }
  }
  const lines = document.body.innerText.split('\n').map(s => s.trim()).filter(s => s.length < 200);
  const about = /cupom|c[oó]digo|coupon|voucher/i;
  const bad = /inv[aá]lid|expirad|expirou|venceu|n[aã]o (é|e|foi|está|esta|existe|pode|encontrad|dispon|aplic|se aplica)|esgotad|invalid|expired/i;
  const good = /aplicad|adicionad|sucesso|applied/i;
  return {
    field: !!field,
    total,
    errors: lines.filter(l => about.test(l) && bad.test(l)),
    successes: lines.filter(l => about.test(l) && good.test(l) && !bad.test(l)),
    robot: /n[aã]o sou um rob[oô]|captcha/i.test(document.body.innerText)
  };
}
