// Smart Service System v2 — servidor (PDV + ERP multi-balcão)
const express = require('express'), Database = require('better-sqlite3'), crypto = require('crypto'), path = require('path'), fs = require('fs');
const LOJA = process.env.LOJA_NOME || 'Smart Service';
const DB_FILE = process.env.DB_PATH || path.join(__dirname, 'smart.db');
const PERSISTENTE = !!process.env.DB_PATH;
let db = new Database(DB_FILE);
db.pragma('journal_mode=WAL'); db.pragma('foreign_keys=ON');
if (!PERSISTENTE) console.warn('ATENÇÃO: DB_PATH não definido. Em servidores sem disco persistente os dados são apagados a cada reinício.');
db.exec(`
CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS filiais(id INTEGER PRIMARY KEY, nome TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS usuarios(id INTEGER PRIMARY KEY, usuario TEXT UNIQUE NOT NULL, salt TEXT, hash TEXT, perfil TEXT NOT NULL, filial_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessoes(token TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL, criado INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS produtos(id INTEGER PRIMARY KEY, nome TEXT UNIQUE NOT NULL, preco REAL NOT NULL DEFAULT 0, preco_min REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS estoque(produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE, filial_id INTEGER NOT NULL REFERENCES filiais(id), qtd INTEGER NOT NULL DEFAULT 0, minimo INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(produto_id, filial_id));
CREATE TABLE IF NOT EXISTS vendas(id INTEGER PRIMARY KEY, filial_id INTEGER NOT NULL, data TEXT NOT NULL, usuario TEXT NOT NULL, pagamento TEXT NOT NULL, total REAL NOT NULL, total_tabela REAL NOT NULL);
CREATE TABLE IF NOT EXISTS itens_venda(id INTEGER PRIMARY KEY, venda_id INTEGER NOT NULL, produto_id INTEGER, nome TEXT NOT NULL, qtd INTEGER NOT NULL, preco_tabela REAL NOT NULL, preco REAL NOT NULL);
CREATE TABLE IF NOT EXISTS transferencias(id INTEGER PRIMARY KEY, data TEXT NOT NULL, de INTEGER NOT NULL, para INTEGER NOT NULL, usuario TEXT NOT NULL, status TEXT NOT NULL, fim TEXT, fim_por TEXT);
CREATE TABLE IF NOT EXISTS itens_transf(id INTEGER PRIMARY KEY, transf_id INTEGER NOT NULL, produto_id INTEGER NOT NULL, nome TEXT NOT NULL, qtd INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vendedores(id INTEGER PRIMARY KEY, filial_id INTEGER NOT NULL, nome TEXT NOT NULL, ativo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS caixas(id INTEGER PRIMARY KEY, filial_id INTEGER NOT NULL, usuario TEXT NOT NULL, aberto_em TEXT NOT NULL, fundo REAL NOT NULL, status TEXT NOT NULL, fechado_em TEXT, fecho TEXT);
CREATE TABLE IF NOT EXISTS caixa_mov(id INTEGER PRIMARY KEY, caixa_id INTEGER NOT NULL, tipo TEXT NOT NULL, valor REAL NOT NULL, motivo TEXT, data TEXT NOT NULL, usuario TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS movimentos(id INTEGER PRIMARY KEY, data TEXT NOT NULL, produto_id INTEGER, nome TEXT NOT NULL, filial_id INTEGER NOT NULL, tipo TEXT NOT NULL, qtd INTEGER NOT NULL, origem TEXT, destino TEXT, usuario TEXT, recebedor TEXT, ref TEXT);
CREATE TABLE IF NOT EXISTS pedidos(id INTEGER PRIMARY KEY, data TEXT NOT NULL, filial_id INTEGER NOT NULL, usuario TEXT NOT NULL, relatorio TEXT NOT NULL);
`);
for (const m of ["ALTER TABLE filiais ADD COLUMN codigo TEXT", "ALTER TABLE filiais ADD COLUMN meta REAL NOT NULL DEFAULT 0", "ALTER TABLE filiais ADD COLUMN dias TEXT NOT NULL DEFAULT '1,2,3,4,5'", "ALTER TABLE usuarios ADD COLUMN nome TEXT", "ALTER TABLE estoque ADD COLUMN libera INTEGER NOT NULL DEFAULT 1", "ALTER TABLE vendas ADD COLUMN caixa_id INTEGER", "ALTER TABLE vendas ADD COLUMN vendedor_id INTEGER", "ALTER TABLE vendas ADD COLUMN vendedor TEXT", "ALTER TABLE produtos ADD COLUMN barcode TEXT", "ALTER TABLE produtos ADD COLUMN na_lista INTEGER NOT NULL DEFAULT 1", "ALTER TABLE itens_transf ADD COLUMN qtd_recebida INTEGER", "ALTER TABLE pedidos ADD COLUMN tipo TEXT NOT NULL DEFAULT 'planilha'", "ALTER TABLE pedidos ADD COLUMN status TEXT NOT NULL DEFAULT 'enviado'", "ALTER TABLE pedidos ADD COLUMN conferencia TEXT"]) { try { db.exec(m); } catch (e) {} }

const now = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' });
if (!db.prepare("SELECT 1 FROM config WHERE k='criado_em'").get()) db.prepare("INSERT INTO config VALUES('criado_em',?)").run(now());
const r2 = v => Math.round(v * 100) / 100;
const bad = (m, s = 400) => { const e = new Error(m); e.status = s; throw e; };
const FN = id => (db.prepare('SELECT nome FROM filiais WHERE id=?').get(id) || {}).nome || '';
const mov = (p, f, tipo, qtd, o = {}) => db.prepare('INSERT INTO movimentos(data,produto_id,nome,filial_id,tipo,qtd,origem,destino,usuario,recebedor,ref) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(now(), p.id, p.nome, f, tipo, qtd, o.origem || '', o.destino || '', o.usuario || '', o.recebedor || '', o.ref || '');

const SEED = [["Suporte",10],["Slim fixo",9],["Suporte compacto",10],["Suporte LCD",7],["Fixo inclinável",10],["Suporte articulado",7],["Suporte triarticulado",8],["Antena digital",20],["Anti surto",16],["Teclado gamer",1],["Mini teclado",1],["Caixa espada",6],["Microfone duplo Gold",1],["Microfone Gold",1],["Projetor",2],["Mouse",5],["Cooler",3],["Fone i12",10],["Fone Sportivo",2],["Caneta tablete",2],["Games stick",4],["Fone gamer",1],["Conversor",1],["Kit teclado com mouse",1],["Teclado",1],["Fone A Gold FN-B41 preto",2],["Fone A Gold FN-B41 dourado",1],["Fone A Gold FN-B40",1],["Caixa de som A Gold SM-53 (Alexa branca)",1],["Caixa de som A Gold SM-54 (Alexa preta)",1],["Caixa de som A Gold SM-51",1],["Caixa de som A Gold SM-33",1],["Caixa de som A Gold SM-33b",1],["Caixa de som A Gold SM-10",1],["Rádio portátil pequeno One X",4],["Rádio grande Lehmox",2],["Rádio com relógio Kapbom",1],["Headphone Fam HAZE",5],["Smartwatch A Gold RL26 (prata)",2],["Smartwatch A Gold RL-51 (prata)",1],["Smartwatch A Gold RL-27",2],["Smartwatch Homewear HW12 Mini (prata)",1]];
if (!db.prepare('SELECT 1 FROM filiais').get()) db.transaction(() => {
  const f = db.prepare("INSERT INTO filiais(nome,codigo) VALUES('Matriz','MTZ-0001')").run().lastInsertRowid;
  for (const [n, q] of SEED) { const p = db.prepare('INSERT INTO produtos(nome) VALUES(?)').run(n).lastInsertRowid; db.prepare('INSERT INTO estoque(produto_id,filial_id,qtd) VALUES(?,?,?)').run(p, f, q); mov({ id: p, nome: n }, f, 'estoque inicial', q, { destino: 'Matriz', usuario: 'sistema' }); }
})();

db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ix_barcode ON produtos(barcode)");
db.exec("UPDATE produtos SET barcode='SS'||printf('%06d',id) WHERE barcode IS NULL OR barcode=''");

const h = fn => (req, res) => { try { res.json(fn(req, res) ?? { ok: true }); } catch (e) { if (e.status) res.status(e.status).json({ erro: e.message }); else { console.error(e); res.status(500).json({ erro: 'Erro interno' }); } } };
const hashPw = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');
const auth = adm => (req, res, next) => {
  const t = (req.headers.authorization || '').slice(7);
  const u = t && db.prepare('SELECT u.* FROM sessoes s JOIN usuarios u ON u.id=s.usuario_id WHERE s.token=? AND s.criado>?').get(t, Date.now() - 12 * 3600e3);
  if (!u) return res.status(401).json({ erro: 'Sessão expirada. Entre novamente.' });
  if (adm && u.perfil !== 'admin') return res.status(403).json({ erro: 'Apenas o administrador pode fazer isso.' });
  req.u = u; next();
};
const fil = (req, id) => { id = +id || req.u.filial_id; if (!db.prepare('SELECT 1 FROM filiais WHERE id=?').get(id)) bad('Filial inválida'); if (req.u.perfil !== 'admin' && id !== req.u.filial_id) bad('Sem acesso a este balcão.', 403); return id; };
const getVenda = id => { const v = db.prepare('SELECT v.*, f.nome filial, f.codigo codigo FROM vendas v JOIN filiais f ON f.id=v.filial_id WHERE v.id=?').get(id); if (v) v.itens = db.prepare('SELECT * FROM itens_venda WHERE venda_id=? ORDER BY id').all(id); return v; };
const baixa = (prod, filial, qtd, nome) => { if (db.prepare('UPDATE estoque SET qtd=qtd-? WHERE produto_id=? AND filial_id=? AND qtd>=?').run(qtd, prod, filial, qtd).changes === 0) bad('Estoque insuficiente de ' + nome); };
const PAGS = ['Dinheiro', 'Pix', 'Cartão de débito', 'Cartão de crédito'];

const app = express();
app.use(express.json({ limit: '2mb' }));
const falhas = new Map();
const VERSAO = '2.2';
app.get('/api/status', h(() => ({ precisaCriarAdmin: !db.prepare('SELECT 1 FROM usuarios').get(), loja: LOJA, versao: VERSAO })));
app.post('/api/setup', h(req => {
  if (db.prepare('SELECT 1 FROM usuarios').get()) bad('Já configurado', 403);
  const { usuario, senha, nome } = req.body; if (!usuario || !senha || senha.length < 4) bad('Informe usuário e senha (mín. 4).');
  const s = crypto.randomBytes(8).toString('hex');
  db.prepare("INSERT INTO usuarios(usuario,nome,salt,hash,perfil,filial_id) VALUES(?,?,?,?,'admin',(SELECT MIN(id) FROM filiais))").run(usuario.trim(), (nome || usuario).trim(), s, hashPw(senha, s));
}));
app.post('/api/login', h(req => {
  const { usuario = '', senha = '' } = req.body, k = req.ip + usuario, f = falhas.get(k) || { n: 0, t: 0 };
  if (f.n >= 5 && Date.now() - f.t < 300e3) bad('Muitas tentativas. Aguarde 5 minutos.', 429);
  const u = db.prepare('SELECT * FROM usuarios WHERE usuario=?').get(usuario.trim());
  if (!u || !crypto.timingSafeEqual(Buffer.from(hashPw(senha, u.salt)), Buffer.from(u.hash))) { falhas.set(k, { n: f.n + 1, t: Date.now() }); bad('Usuário ou senha incorretos.', 401); }
  falhas.delete(k);
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('DELETE FROM sessoes WHERE criado<?').run(Date.now() - 12 * 3600e3);
  db.prepare('INSERT INTO sessoes VALUES(?,?,?)').run(token, u.id, Date.now());
  return { token, usuario: u.usuario, nome: u.nome || u.usuario, perfil: u.perfil, filial_id: u.filial_id };
}));

// Balcões
app.get('/api/filiais', auth(), h(() => db.prepare('SELECT * FROM filiais ORDER BY nome').all()));
const fdados = b => { const nome = (b.nome || '').trim(), codigo = (b.codigo || '').trim(), meta = r2(+b.meta || 0), dias = String(b.dias || '1,2,3,4,5').replace(/[^1-7,]/g, ''); if (!nome || meta < 0 || !dias) bad('Dados do balcão inválidos.'); return [nome, codigo, meta, dias]; };
app.post('/api/filiais', auth(1), h(req => { const d = fdados(req.body); db.transaction(() => { try { const id = db.prepare('INSERT INTO filiais(nome,codigo,meta,dias) VALUES(?,?,?,?)').run(...d).lastInsertRowid; db.prepare('INSERT INTO estoque(produto_id,filial_id,qtd) SELECT id,?,0 FROM produtos').run(id); } catch (e) { bad('Já existe um balcão com esse nome.'); } })(); }));
app.put('/api/filiais/:id', auth(1), h(req => { try { db.prepare('UPDATE filiais SET nome=?,codigo=?,meta=?,dias=? WHERE id=?').run(...fdados(req.body), req.params.id); } catch (e) { if (e.status) throw e; bad('Já existe um balcão com esse nome.'); } }));
app.get('/api/vendedores', auth(), h(req => db.prepare('SELECT * FROM vendedores WHERE filial_id=? AND ativo=1 ORDER BY nome').all(fil(req, req.query.filial))));
app.post('/api/vendedores', auth(1), h(req => { const n = (req.body.nome || '').trim(); if (!n) bad('Informe o nome do vendedor.'); db.prepare('INSERT INTO vendedores(filial_id,nome) VALUES(?,?)').run(fil(req, req.body.filial_id), n); }));
app.delete('/api/vendedores/:id', auth(1), h(req => { db.prepare('UPDATE vendedores SET ativo=0 WHERE id=?').run(req.params.id); }));

// Estoque e produtos
app.get('/api/estoque', auth(), h(req => db.prepare('SELECT p.id,p.nome,p.barcode,p.na_lista,p.preco,p.preco_min,e.qtd,e.minimo,e.libera FROM produtos p JOIN estoque e ON e.produto_id=p.id AND e.filial_id=? ORDER BY p.nome COLLATE NOCASE').all(fil(req, req.query.filial))));
app.get('/api/geral', auth(), h(() => db.prepare('SELECT produto_id,filial_id,qtd FROM estoque').all()));
const dupMsg = e => /barcode/.test(e.message) ? 'Esse código de barras já está em uso por outro produto.' : 'Já existe um produto com esse nome.';
app.post('/api/produtos', auth(1), h(req => {
  const nome = (req.body.nome || '').trim(), preco = r2(+req.body.preco || 0), min = req.body.preco_min === '' || req.body.preco_min == null ? preco : r2(+req.body.preco_min), bcIn = String(req.body.barcode || '').trim();
  if (!nome || preco < 0 || min < 0 || min > preco) bad('Dados inválidos (o mínimo não pode passar do preço).');
  return db.transaction(() => { try { const id = db.prepare('INSERT INTO produtos(nome,preco,preco_min) VALUES(?,?,?)').run(nome, preco, min).lastInsertRowid; db.prepare('UPDATE produtos SET barcode=? WHERE id=?').run(bcIn || 'SS' + String(id).padStart(6, '0'), id); db.prepare('INSERT INTO estoque(produto_id,filial_id) SELECT ?,id FROM filiais').run(id); return { id }; } catch (e) { bad(dupMsg(e)); } })();
}));
app.put('/api/produtos/:id', auth(1), h(req => {
  const nome = (req.body.nome || '').trim(), preco = r2(+req.body.preco || 0), min = r2(+req.body.preco_min || 0), minimo = Math.max(0, parseInt(req.body.minimo) || 0), b = String(req.body.barcode ?? '').trim();
  if (!nome || preco < 0 || min < 0 || min > preco) bad('Dados inválidos (o mínimo não pode passar do preço).');
  try { db.prepare("UPDATE produtos SET nome=?,preco=?,preco_min=?,barcode=COALESCE(NULLIF(?,''),barcode) WHERE id=?").run(nome, preco, min, b, req.params.id); } catch (e) { bad(dupMsg(e)); }
  if (req.body.filial_id) db.prepare('UPDATE estoque SET minimo=?,libera=? WHERE produto_id=? AND filial_id=?').run(minimo, req.body.libera == 0 ? 0 : 1, req.params.id, req.body.filial_id);
}));
app.delete('/api/produtos/:id', auth(1), h(req => { db.prepare('DELETE FROM produtos WHERE id=?').run(req.params.id); }));
app.post('/api/estoque', auth(1), h(req => {
  const { produto_id, filial_id, tipo } = req.body, q = parseInt(req.body.qtd), p = db.prepare('SELECT * FROM produtos WHERE id=?').get(produto_id), e = db.prepare('SELECT qtd FROM estoque WHERE produto_id=? AND filial_id=?').get(produto_id, filial_id);
  if (!p || !e || !(q >= 0) || (tipo === 'entrada' && q < 1)) bad('Quantidade inválida.');
  const fn = FN(filial_id);
  db.transaction(() => {
    if (tipo === 'ajuste') { db.prepare('UPDATE estoque SET qtd=? WHERE produto_id=? AND filial_id=?').run(q, produto_id, filial_id); mov(p, filial_id, 'ajuste', q - e.qtd, { origem: fn, destino: fn, usuario: req.u.usuario, ref: 'Ajuste de inventário' }); }
    else { db.prepare('UPDATE estoque SET qtd=qtd+? WHERE produto_id=? AND filial_id=?').run(q, produto_id, filial_id); mov(p, filial_id, 'entrada', q, { origem: 'Fornecedor/Compra', destino: fn, usuario: req.u.usuario, recebedor: req.u.usuario }); }
  })();
}));
app.get('/api/movimentos', auth(), h(req => {
  const f = req.u.perfil === 'admin' && req.query.filial === 'todas' ? null : fil(req, req.query.filial), hoje = now().slice(0, 10), de = req.query.de || hoje.slice(0, 8) + '01', ate = req.query.ate || hoje;
  return db.prepare(`SELECT m.*, f.nome filial FROM movimentos m JOIN filiais f ON f.id=m.filial_id WHERE substr(m.data,1,10) BETWEEN ? AND ? ${f ? 'AND m.filial_id=?' : ''} ${req.query.tipo ? 'AND m.tipo=?' : ''} ORDER BY m.id DESC LIMIT 600`).all(de, ate, ...(f ? [f] : []), ...(req.query.tipo ? [req.query.tipo] : []));
}));

// Caixa: abertura, sangria, suprimento e fechamento com conferência
const caixaAberto = u => db.prepare("SELECT * FROM caixas WHERE usuario=? AND status='aberto'").get(u.usuario);
const resumo = c => {
  const v = {}; for (const p of PAGS) v[p] = 0;
  for (const r of db.prepare('SELECT pagamento, SUM(total) t FROM vendas WHERE caixa_id=? GROUP BY pagamento').all(c.id)) v[r.pagamento] = r2(r.t);
  const m = tipo => r2(db.prepare('SELECT COALESCE(SUM(valor),0) s FROM caixa_mov WHERE caixa_id=? AND tipo=?').get(c.id, tipo).s);
  const sang = m('sangria'), sup = m('suprimento'), n = db.prepare('SELECT COUNT(*) n FROM vendas WHERE caixa_id=?').get(c.id).n;
  return { vendas: v, totalVendas: r2(Object.values(v).reduce((a, b) => a + b, 0)), nVendas: n, sangria: sang, suprimento: sup, fundo: c.fundo, esperadoDinheiro: r2(c.fundo + v['Dinheiro'] + sup - sang) };
};
const caixaInfo = c => ({ ...c, filial: FN(c.filial_id), resumo: resumo(c), movs: db.prepare('SELECT * FROM caixa_mov WHERE caixa_id=? ORDER BY id').all(c.id), fecho: c.fecho ? JSON.parse(c.fecho) : null });
app.get('/api/caixa', auth(), h(req => { const c = caixaAberto(req.u); return c ? caixaInfo(c) : { fechado: true }; }));
app.post('/api/caixa/abrir', auth(), h(req => {
  if (caixaAberto(req.u)) bad('Você já tem um caixa aberto.');
  const f = fil(req, req.body.filial_id), fundo = r2(+req.body.fundo || 0); if (fundo < 0) bad('Valor inválido.');
  db.prepare("INSERT INTO caixas(filial_id,usuario,aberto_em,fundo,status) VALUES(?,?,?,?,'aberto')").run(f, req.u.usuario, now(), fundo);
}));
app.post('/api/caixa/mov', auth(), h(req => {
  const c = caixaAberto(req.u); if (!c) bad('Abra o caixa primeiro.');
  const { tipo } = req.body, valor = r2(+req.body.valor); if (!['sangria', 'suprimento'].includes(tipo) || !(valor > 0)) bad('Informe um valor válido.');
  if (tipo === 'sangria' && valor > resumo(c).esperadoDinheiro) bad('A sangria é maior que o dinheiro disponível no caixa.');
  db.prepare('INSERT INTO caixa_mov(caixa_id,tipo,valor,motivo,data,usuario) VALUES(?,?,?,?,?,?)').run(c.id, tipo, valor, (req.body.motivo || '').slice(0, 120), now(), req.u.usuario);
}));
app.post('/api/caixa/fechar', auth(), h(req => {
  const c = caixaAberto(req.u); if (!c) bad('Não há caixa aberto.');
  const rs = resumo(c), cont = {}, dif = {};
  PAGS.forEach((p, i) => { const k = ['dinheiro', 'pix', 'debito', 'credito'][i], v = r2(+String(req.body[k] ?? '').replace(',', '.')); if (isNaN(v) || v < 0) bad('Informe os valores contados de todas as formas de pagamento.'); cont[p] = v; dif[p] = r2(v - (p === 'Dinheiro' ? rs.esperadoDinheiro : rs.vendas[p])); });
  db.prepare("UPDATE caixas SET status='fechado',fechado_em=?,fecho=? WHERE id=?").run(now(), JSON.stringify({ resumo: rs, contado: cont, dif, obs: (req.body.obs || '').slice(0, 200) }), c.id);
  return caixaInfo(db.prepare('SELECT * FROM caixas WHERE id=?').get(c.id));
}));
app.get('/api/caixas', auth(), h(req => { const f = req.u.perfil === 'admin' && req.query.filial === 'todas' ? null : fil(req, req.query.filial); return db.prepare(`SELECT c.id,c.usuario,c.aberto_em,c.fechado_em,c.status,f.nome filial FROM caixas c JOIN filiais f ON f.id=c.filial_id ${f ? 'WHERE c.filial_id=?' : ''} ORDER BY c.id DESC LIMIT 100`).all(...(f ? [f] : [])); }));
app.get('/api/caixas/:id', auth(), h(req => { const c = db.prepare('SELECT * FROM caixas WHERE id=?').get(req.params.id); if (!c) bad('Caixa não encontrado', 404); fil(req, c.filial_id); return caixaInfo(c); }));

// Vendas
app.post('/api/vendas', auth(), h(req => {
  const c = caixaAberto(req.u); if (!c) bad('Abra o caixa antes de vender.');
  const f = c.filial_id, { pagamento, itens } = req.body;
  if (!Array.isArray(itens) || !itens.length) bad('O carrinho está vazio.');
  if (!PAGS.includes(pagamento)) bad('Forma de pagamento inválida.');
  const vends = db.prepare('SELECT * FROM vendedores WHERE filial_id=? AND ativo=1').all(f);
  let vend = null; if (vends.length) { vend = vends.find(x => x.id == req.body.vendedor_id); if (!vend) bad('Escolha o vendedor desta venda.'); }
  const id = db.transaction(() => {
    const vid = db.prepare('INSERT INTO vendas(filial_id,data,usuario,pagamento,total,total_tabela,caixa_id,vendedor_id,vendedor) VALUES(?,?,?,?,0,0,?,?,?)').run(f, now(), req.u.usuario, pagamento, c.id, vend ? vend.id : null, vend ? vend.nome : (req.u.nome || req.u.usuario)).lastInsertRowid;
    let tot = 0, tab = 0;
    for (const i of itens) {
      const q = Math.floor(+i.qtd), pr = r2(+i.preco), p = db.prepare('SELECT * FROM produtos WHERE id=?').get(i.produto_id);
      if (!p) bad('Produto inválido.'); if (!(q > 0)) bad('Quantidade inválida.');
      if (!(p.preco > 0)) bad('Defina o preço de ' + p.nome + ' (administrador).');
      if (!(pr > 0) || pr < p.preco_min) bad(`Preço de ${p.nome} abaixo do mínimo (R$ ${p.preco_min.toFixed(2).replace('.', ',')}).`);
      baixa(p.id, f, q, p.nome);
      db.prepare('INSERT INTO itens_venda(venda_id,produto_id,nome,qtd,preco_tabela,preco) VALUES(?,?,?,?,?,?)').run(vid, p.id, p.nome, q, p.preco, pr);
      mov(p, f, 'venda', -q, { origem: FN(f), destino: 'Cliente', usuario: req.u.usuario, recebedor: 'Cliente', ref: 'Venda #' + vid });
      tot += q * pr; tab += q * p.preco;
    }
    db.prepare('UPDATE vendas SET total=?,total_tabela=? WHERE id=?').run(r2(tot), r2(tab), vid);
    return vid;
  })();
  return getVenda(id);
}));
app.get('/api/vendas', auth(), h(req => {
  const f = req.u.perfil === 'admin' && req.query.filial === 'todas' ? null : fil(req, req.query.filial);
  return db.prepare(`SELECT v.*, f.nome filial, (SELECT group_concat(nome||' ×'||qtd, ', ') FROM itens_venda WHERE venda_id=v.id) resumo FROM vendas v JOIN filiais f ON f.id=v.filial_id ${f ? 'WHERE v.filial_id=?' : ''} ORDER BY v.id DESC LIMIT 200`).all(...(f ? [f] : []));
}));
app.get('/api/vendas/:id', auth(), h(req => { const v = getVenda(req.params.id); if (!v) bad('Venda não encontrada', 404); fil(req, v.filial_id); return v; }));

// Transferências
const transfs = (where, p) => db.prepare(`SELECT t.*, a.nome origem, b.nome destino, (SELECT group_concat(nome||' ×'||qtd, ', ') FROM itens_transf WHERE transf_id=t.id) resumo FROM transferencias t JOIN filiais a ON a.id=t.de JOIN filiais b ON b.id=t.para ${where} ORDER BY t.id DESC LIMIT 100`).all(...p);
const getTransf = id => { const t = db.prepare('SELECT t.*, a.nome origem, a.codigo cod_origem, b.nome destino, b.codigo cod_destino FROM transferencias t JOIN filiais a ON a.id=t.de JOIN filiais b ON b.id=t.para WHERE t.id=?').get(id); if (t) t.itens = db.prepare('SELECT it.produto_id,it.nome,it.qtd,it.qtd_recebida,p.barcode FROM itens_transf it LEFT JOIN produtos p ON p.id=it.produto_id WHERE it.transf_id=? ORDER BY it.id').all(id); return t; };
app.get('/api/transferencias/:id', auth(), h(req => { const t = getTransf(req.params.id); if (!t) bad('Transferência não encontrada', 404); if (req.u.perfil !== 'admin' && req.u.filial_id !== t.de && req.u.filial_id !== t.para) bad('Sem acesso a esta transferência.', 403); return t; }));
app.get('/api/transferencias', auth(), h(req => req.u.perfil === 'admin' ? transfs('', []) : transfs('WHERE t.de=? OR t.para=?', [req.u.filial_id, req.u.filial_id])));
app.post('/api/transferencias', auth(), h(req => {
  const de = fil(req, req.body.de), para = +req.body.para, itens = req.body.itens;
  if (!db.prepare('SELECT 1 FROM filiais WHERE id=?').get(para) || para === de) bad('Escolha um balcão de destino diferente.');
  if (!Array.isArray(itens) || !itens.length) bad('Escolha ao menos um produto.');
  return getTransf(db.transaction(() => {
    const id = db.prepare("INSERT INTO transferencias(data,de,para,usuario,status) VALUES(?,?,?,?,'em_transito')").run(now(), de, para, req.u.usuario).lastInsertRowid;
    for (const i of itens) {
      const q = Math.floor(+i.qtd), p = db.prepare('SELECT * FROM produtos WHERE id=?').get(i.produto_id);
      if (!p || !(q > 0)) bad('Item inválido.');
      baixa(p.id, de, q, p.nome);
      db.prepare('INSERT INTO itens_transf(transf_id,produto_id,nome,qtd) VALUES(?,?,?,?)').run(id, p.id, p.nome, q);
      mov(p, de, 'transferência (saída)', -q, { origem: FN(de), destino: FN(para), usuario: req.u.usuario, ref: 'Transf. #' + id });
    }
    return id;
  })());
}));
app.post('/api/transferencias/:id/:acao', auth(), h(req => {
  const t = db.prepare('SELECT * FROM transferencias WHERE id=?').get(req.params.id), a = req.params.acao;
  if (!t || t.status !== 'em_transito') bad('Transferência não está em trânsito.');
  const adm = req.u.perfil === 'admin';
  if (!['receber', 'cancelar'].includes(a)) bad('Ação inválida');
  if (a === 'receber' && !adm && req.u.filial_id !== t.para) bad('Só o balcão de destino pode receber.', 403);
  if (a === 'cancelar' && !adm && req.u.filial_id !== t.de) bad('Só o balcão de origem pode cancelar.', 403);
  const rec = a === 'receber' && Array.isArray(req.body.recebidos) ? req.body.recebidos : null;
  db.transaction(() => {
    const alvo = a === 'receber' ? t.para : t.de;
    for (const i of db.prepare('SELECT * FROM itens_transf WHERE transf_id=?').all(t.id)) {
      let q = i.qtd;
      if (rec) { const r = rec.find(x => +x.produto_id === i.produto_id); q = Math.max(0, Math.min(i.qtd, Math.floor(+(r && r.qtd) || 0))); }
      if (a === 'receber') db.prepare('UPDATE itens_transf SET qtd_recebida=? WHERE id=?').run(q, i.id);
      const o = { origem: FN(t.de), destino: FN(t.para), usuario: t.usuario, recebedor: req.u.usuario, ref: 'Transf. #' + t.id };
      if (q > 0) { db.prepare('UPDATE estoque SET qtd=qtd+? WHERE produto_id=? AND filial_id=?').run(q, i.produto_id, alvo); mov({ id: i.produto_id, nome: i.nome }, alvo, a === 'receber' ? 'transferência (entrada)' : 'transferência cancelada', q, o); }
      if (a === 'receber' && q < i.qtd) mov({ id: i.produto_id, nome: i.nome }, alvo, 'divergência de transferência', 0, { ...o, ref: `Transf. #${t.id}: faltaram ${i.qtd - q} un.` });
    }
    db.prepare('UPDATE transferencias SET status=?,fim=?,fim_por=? WHERE id=?').run(a === 'receber' ? 'recebida' : 'cancelada', now(), req.u.usuario, t.id);
  })();
  return getTransf(t.id);
}));

// Painel e relatórios (valores diários e do mês são calculados direto das vendas gravadas)
const escala = (dias, data) => { const [y, m, d] = data.split('-').map(Number), set = new Set(dias.split(',').map(Number)), last = new Date(y, m, 0).getDate(); let tot = 0, dec = 0; for (let i = 1; i <= last; i++) { if (set.has(new Date(y, m - 1, i).getDay() || 7)) { tot++; if (i <= d) dec++; } } return { tot, dec, rest: tot - dec }; };
const agg = rs => { const m = {}, T = { n: 0, t: 0, p: 0 }; for (const r of rs) { const a = m[r.vend] ||= { n: 0, t: 0, p: 0 }; for (const x of [a, T]) { x.n++; x.t += r.total; x.p += r.pecas; } } const f = a => ({ ...a, t: r2(a.t), ticket: a.n ? r2(a.t / a.n) : 0 }); return { total: f(T), vend: Object.entries(m).map(([nome, a]) => ({ nome, ...f(a) })).sort((a, b) => b.t - a.t) }; };
app.get('/api/painel', auth(), h(req => {
  const f = fil(req, req.query.filial), hoje = now().slice(0, 10), fl = db.prepare('SELECT * FROM filiais WHERE id=?').get(f);
  const rows = db.prepare('SELECT total, substr(data,1,10) dia FROM vendas WHERE filial_id=? AND substr(data,1,10) BETWEEN ? AND ?').all(f, hoje.slice(0, 8) + '01', hoje);
  const dia = rows.filter(r => r.dia === hoje), t = a => r2(a.reduce((s, r) => s + r.total, 0));
  return { vendas: dia.length, total: t(dia), mes: t(rows), meta: fl.meta, baixo: db.prepare('SELECT COUNT(*) n FROM estoque WHERE filial_id=? AND qtd<=minimo').get(f).n, receber: db.prepare("SELECT COUNT(*) n FROM transferencias WHERE para=? AND status='em_transito'").get(f).n };
}));
app.get('/api/rel/dia', auth(), h(req => {
  const f = fil(req, req.query.filial), data = req.query.data || now().slice(0, 10), fl = db.prepare('SELECT * FROM filiais WHERE id=?').get(f), mes1 = data.slice(0, 8) + '01';
  const rows = db.prepare("SELECT v.total, COALESCE(v.vendedor,v.usuario) vend, substr(v.data,1,10) dia, (SELECT COALESCE(SUM(qtd),0) FROM itens_venda WHERE venda_id=v.id) pecas FROM vendas v WHERE v.filial_id=? AND substr(v.data,1,10) BETWEEN ? AND ?").all(f, mes1, data);
  const dia = agg(rows.filter(r => r.dia === data)), mes = agg(rows), esc = escala(fl.dias, data), ativos = Math.max(1, db.prepare('SELECT COUNT(*) n FROM vendedores WHERE filial_id=? AND ativo=1').get(f).n);
  const analisa = (m, meta) => {
    const proj = esc.dec ? r2(m.t / esc.dec * esc.tot) : 0, vd = esc.dec ? m.n / esc.dec : 0, falta = r2(Math.max(0, meta - m.t)), restVendas = vd * esc.rest;
    const ticketNec = falta > 0 && restVendas > 0 ? r2(falta / restVendas) : 0;
    let s = 'sem meta definida'; if (meta > 0) s = m.t >= meta ? 'meta batida' : proj >= meta ? 'no ritmo de bater a meta' : esc.rest > 0 ? 'abaixo do ritmo' : 'meta não batida';
    return { projecao: proj, projVendas: Math.round(m.n / Math.max(1, esc.dec) * esc.tot), falta, ticketNecessario: ticketNec, ticketAtual: m.ticket, aumentarTicket: meta > 0 && proj < meta && ticketNec > m.ticket, status: s };
  };
  const rank = lista => lista.map((v, i) => ({ pos: i + 1, ...v })), metaInd = r2(fl.meta / ativos);
  return { data, filial: { nome: fl.nome, codigo: fl.codigo, meta: fl.meta, dias: fl.dias }, escala: esc, metaDiaria: esc.tot ? r2(fl.meta / esc.tot) : 0, metaIndividual: metaInd,
    dia: { ...dia, ranking: rank(dia.vend) }, mes: { ...mes, ranking: rank(mes.vend.map(v => ({ ...v, ...analisa(v, metaInd) }))), balcao: analisa(mes.total, fl.meta) } };
}));

// Pedidos de material: lista, planilha e conferência de recebimento
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ctxFil = f => {
  const fl = db.prepare('SELECT * FROM filiais WHERE id=?').get(f), hoje = now().slice(0, 10), set = new Set(fl.dias.split(',').map(Number)); let dt = 0;
  for (let i = 0; i < 30; i++) if (set.has(new Date(Date.now() - i * 864e5).getDay() || 7)) dt++;
  const vend = {}; for (const r of db.prepare("SELECT iv.produto_id id, SUM(iv.qtd) q FROM itens_venda iv JOIN vendas v ON v.id=iv.venda_id WHERE v.filial_id=? AND substr(v.data,1,10)>=date(?, '-30 day') GROUP BY iv.produto_id").all(f, hoje)) vend[r.id] = r.q;
  return { fl, set, dt, vend };
};
const infoP = (c, p) => { const q30 = c.vend[p.id] || 0, md = c.dt ? q30 / c.dt : 0, sem = md * c.set.size, alvo = Math.max(p.minimo * 2, p.minimo + Math.ceil(sem)); return { q30, mediaDia: r2(md), consumoSemana: r2(sem), alvo, sugerido: Math.max(0, alvo - p.qtd), previsto: r2(p.qtd - sem) }; };
const SQL_P = 'SELECT p.id,p.nome,p.barcode,p.na_lista,e.qtd,e.minimo,e.libera FROM produtos p JOIN estoque e ON e.produto_id=p.id AND e.filial_id=?';
const linhaP = (c, p, nome, sol) => {
  const i = infoP(c, p), b = { produto_id: p.id, nome, produto: p.nome, barcode: p.barcode, qtd: p.qtd, minimo: p.minimo, solicitado: sol, ...i };
  if (!p.libera) return { ...b, status: 'nao_liberado', sugerido: 0, pedir: 0 };
  const rep = p.qtd <= p.minimo; return { ...b, status: rep ? 'repor' : 'ok', sugerido: rep ? i.sugerido : 0, pedir: sol > 0 ? sol : (rep ? i.sugerido : 0) };
};
app.get('/api/lista', auth(), h(req => { const f = fil(req, req.query.filial), c = ctxFil(f); return db.prepare(SQL_P + ' WHERE p.na_lista=1 ORDER BY p.nome COLLATE NOCASE').all(f).map(p => { const l = linhaP(c, p, p.nome, 0); return { id: p.id, nome: p.nome, barcode: p.barcode, qtd: p.qtd, minimo: p.minimo, libera: p.libera, status: l.status, sugerido: l.sugerido, consumoSemana: l.consumoSemana }; }); }));
app.post('/api/lista/:id', auth(1), h(req => { db.prepare('UPDATE produtos SET na_lista=? WHERE id=?').run(req.body.na_lista ? 1 : 0, req.params.id); }));
app.post('/api/pedidos', auth(), h(req => {
  const f = fil(req, req.body.filial_id), c = ctxFil(f), tipo = req.body.tipo === 'lista' ? 'lista' : 'planilha', itens = (req.body.itens || []).slice(0, 2000);
  if (!itens.length) bad(tipo === 'lista' ? 'Informe a quantidade de ao menos um item.' : 'A planilha não trouxe nenhum item.');
  const prods = db.prepare(SQL_P).all(f), usados = new Set();
  const linhas = itens.map(it => {
    let p = it.produto_id ? prods.find(x => x.id === +it.produto_id) : null; const n = norm(it.nome);
    if (!p && n) { p = prods.find(x => norm(x.nome) === n || (x.barcode && String(it.nome).trim() === x.barcode)); if (!p) { const k = prods.filter(x => norm(x.nome).includes(n) || n.includes(norm(x.nome))); if (k.length === 1) p = k[0]; } }
    const sol = Math.max(0, Math.floor(+it.qtd || 0));
    if (!p) return { nome: it.nome, status: 'nao_encontrado', solicitado: sol, pedir: 0 };
    usados.add(p.id); return linhaP(c, p, it.nome || p.nome, sol);
  });
  if (tipo === 'lista' && !linhas.some(l => l.pedir > 0)) bad('Informe a quantidade de ao menos um item liberado.');
  const prox = prods.filter(p => p.na_lista && p.libera && !usados.has(p.id)).map(p => ({ produto: p.nome, barcode: p.barcode, qtd: p.qtd, minimo: p.minimo, ...infoP(c, p) })).filter(x => x.previsto <= x.minimo && x.sugerido > 0 && (x.q30 > 0 || x.qtd <= x.minimo));
  const rel = { tipo, filial: { id: f, nome: c.fl.nome, codigo: c.fl.codigo }, operador: { usuario: req.u.usuario, nome: req.u.nome || req.u.usuario }, arquivo: String(req.body.arquivo || '').slice(0, 120), data: now(), linhas, proximaSemana: prox };
  rel.id = db.prepare("INSERT INTO pedidos(data,filial_id,usuario,relatorio,tipo,status) VALUES(?,?,?,?,?,'enviado')").run(rel.data, f, req.u.usuario, JSON.stringify(rel), tipo).lastInsertRowid;
  rel.status = 'enviado'; return rel;
}));
app.get('/api/pedidos', auth(), h(req => db.prepare(`SELECT p.id,p.data,p.usuario,p.tipo,p.status,p.filial_id,f.nome filial,f.codigo FROM pedidos p JOIN filiais f ON f.id=p.filial_id ${req.u.perfil === 'admin' ? '' : 'WHERE p.filial_id=' + (+req.u.filial_id)} ORDER BY p.id DESC LIMIT 100`).all()));
app.get('/api/pedidos/:id', auth(), h(req => { const p = db.prepare('SELECT * FROM pedidos WHERE id=?').get(req.params.id); if (!p) bad('Pedido não encontrado', 404); fil(req, p.filial_id); const r = JSON.parse(p.relatorio); r.id = p.id; r.status = p.status; r.tipo = p.tipo; r.conferencia = p.conferencia ? JSON.parse(p.conferencia) : null; return r; }));
app.post('/api/pedidos/:id/conferir', auth(), h(req => {
  const p = db.prepare('SELECT * FROM pedidos WHERE id=?').get(req.params.id); if (!p) bad('Pedido não encontrado', 404); fil(req, p.filial_id);
  if (p.status !== 'enviado') bad('Este pedido já foi conferido.');
  const rel = JSON.parse(p.relatorio), rec = {};
  for (const i of (req.body.itens || [])) { const q = Math.floor(+i.qtd); if (q > 0) rec[+i.produto_id] = (rec[+i.produto_id] || 0) + q; }
  const esp = rel.linhas.filter(l => l.produto_id && l.pedir > 0), ids = new Set(esp.map(l => l.produto_id));
  const itens = esp.map(l => { const r = rec[l.produto_id] || 0, d = r - l.pedir; return { produto_id: l.produto_id, nome: l.produto, barcode: l.barcode, pedido: l.pedir, recebido: r, dif: d, status: d === 0 ? 'completo' : r === 0 ? 'faltando' : d < 0 ? 'parcial' : 'excedente' }; });
  const extras = Object.keys(rec).filter(k => !ids.has(+k)).map(k => { const pr = db.prepare('SELECT nome,barcode FROM produtos WHERE id=?').get(k); return pr ? { produto_id: +k, nome: pr.nome, barcode: pr.barcode, recebido: rec[k] } : null; }).filter(Boolean);
  const entrada = !(req.body.dar_entrada === false || req.body.dar_entrada === 0 || req.body.dar_entrada === '0');
  const conf = { data: now(), conferente: { usuario: req.u.usuario, nome: req.u.nome || req.u.usuario }, itens, extras, obs: String(req.body.obs || '').slice(0, 200), entrada };
  db.transaction(() => {
    if (entrada) for (const l of [...itens, ...extras]) if (l.recebido > 0) { db.prepare('UPDATE estoque SET qtd=qtd+? WHERE produto_id=? AND filial_id=?').run(l.recebido, l.produto_id, p.filial_id); mov({ id: l.produto_id, nome: l.nome }, p.filial_id, 'entrada', l.recebido, { origem: 'Pedido #' + p.id, destino: FN(p.filial_id), usuario: req.u.usuario, recebedor: req.u.usuario, ref: 'Conferência do pedido #' + p.id }); }
    db.prepare("UPDATE pedidos SET status='conferido', conferencia=? WHERE id=?").run(JSON.stringify(conf), p.id);
  })();
  rel.id = p.id; rel.status = 'conferido'; rel.conferencia = conf; return rel;
}));

// Usuários
app.get('/api/usuarios', auth(1), h(() => db.prepare('SELECT u.id,u.usuario,u.nome,u.perfil,u.filial_id,f.nome filial FROM usuarios u JOIN filiais f ON f.id=u.filial_id ORDER BY u.usuario').all()));
app.post('/api/usuarios', auth(1), h(req => {
  const { usuario = '', senha = '', perfil, filial_id, nome = '' } = req.body;
  if (!usuario.trim() || senha.length < 4 || !['admin', 'operador'].includes(perfil)) bad('Dados inválidos.');
  const s = crypto.randomBytes(8).toString('hex');
  try { db.prepare('INSERT INTO usuarios(usuario,nome,salt,hash,perfil,filial_id) VALUES(?,?,?,?,?,?)').run(usuario.trim(), (nome || usuario).trim(), s, hashPw(senha, s), perfil, filial_id); } catch (e) { bad('Esse usuário já existe.'); }
}));
app.put('/api/usuarios/:id', auth(1), h(req => { if ((req.body.senha || '').length < 4) bad('Senha muito curta.'); const s = crypto.randomBytes(8).toString('hex'); db.prepare('UPDATE usuarios SET salt=?,hash=? WHERE id=?').run(s, hashPw(req.body.senha, s), req.params.id); }));
app.delete('/api/usuarios/:id', auth(1), h(req => { if (+req.params.id === req.u.id) bad('Você não pode excluir o próprio usuário.'); db.prepare('DELETE FROM usuarios WHERE id=?').run(req.params.id); }));

// Banco de dados: situação, backup e restauração
app.get('/api/sistema', auth(1), h(() => ({ arquivo: DB_FILE, persistente: PERSISTENTE, criado: db.prepare("SELECT v FROM config WHERE k='criado_em'").get().v, kb: Math.round(fs.statSync(DB_FILE).size / 1024) })));
app.get('/api/backup', auth(1), (req, res) => { res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="smart-backup-${now().slice(0, 10)}.db"` }); res.send(db.serialize()); });
app.post('/api/restaurar', auth(1), express.raw({ type: '*/*', limit: '80mb' }), h(req => {
  if (!Buffer.isBuffer(req.body) || req.body.length < 100) bad('Arquivo de backup inválido.');
  fs.writeFileSync(DB_FILE + '.novo', req.body);
  try { const t = new Database(DB_FILE + '.novo', { readonly: true }); t.prepare('SELECT COUNT(*) FROM usuarios').get(); t.prepare('SELECT COUNT(*) FROM produtos').get(); t.close(); } catch (e) { try { fs.unlinkSync(DB_FILE + '.novo'); } catch (x) {} bad('Esse arquivo não é um backup válido do sistema.'); }
  db.close(); fs.renameSync(DB_FILE + '.novo', DB_FILE);
  for (const x of ['-wal', '-shm']) { try { fs.unlinkSync(DB_FILE + x); } catch (e) {} }
  setTimeout(() => process.exit(0), 600); return { ok: true, aviso: 'Backup restaurado. O servidor vai reiniciar em instantes.' };
}));

app.use(express.static(path.join(__dirname, 'public')));
app.listen(process.env.PORT || 3000, () => console.log('Smart Service System no ar: porta ' + (process.env.PORT || 3000)));
