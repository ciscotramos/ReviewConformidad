/**
 * Pruebas de la lógica de Code.gs. Ejecutar en la carpeta del repo:  node --test tests/
 * (solo necesita Node 18 o superior, sin instalar nada)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntorno } = require('./entorno');

const CAB_PRODUCTOS = ['COD_INTERNO', 'EAN', 'DESCRIPCION', 'FACTOR'];
const CAB_DOCUMENTOS = ['FECHA', 'ORDEN_COMPRA', 'GUIA', 'FACTURA', 'COD_INTERNO', 'DESCRIPCION', 'CANTIDAD', 'UNIDAD', 'TRANSPORTE'];
const CAB_REVISIONES = ['FECHA_REVISION', 'ORDEN_COMPRA', 'GUIAS', 'ESTADO', 'OK', 'FALTA', 'SOBRA', 'NO_INGRESADO', 'NO_FACTURADO', 'DETALLE_JSON'];

// EAN-13 válidos (dígito de control correcto)
const EAN_A = '4006381333931';
const EAN_B = '7750182001190';
const EAN_C = '7751271000017';

function xmlGuia({ id = 'T001-123', nota = 'ORDEN DE COMPRA: 14863524 FACTURA: F001-999', lineas }) {
  const det = lineas.map(l => `
    <cac:DespatchLine>
      <cbc:DeliveredQuantity unitCode="${l.unidad || 'NIU'}">${l.cantidad}</cbc:DeliveredQuantity>
      <cac:Item>
        <cbc:Description><![CDATA[${l.desc}@#@extra]]></cbc:Description>
        <cac:SellersItemIdentification><cbc:ID>${l.cod}</cbc:ID></cac:SellersItemIdentification>
      </cac:Item>
    </cac:DespatchLine>`).join('');
  return `<?xml version="1.0"?><DespatchAdvice>
    <ext:UBLExtensions><cbc:ID>NO-ES-ESTE</cbc:ID></ext:UBLExtensions>
    <cbc:ID>${id}</cbc:ID><cbc:IssueDate>2026-12-04</cbc:IssueDate>
    <cbc:Note><![CDATA[${nota}]]></cbc:Note>
    <cac:Shipment><cbc:StartDate>2026-12-05</cbc:StartDate></cac:Shipment>
    ${det}</DespatchAdvice>`;
}

function entornoConDatos(extra = {}) {
  return crearEntorno(Object.assign({
    hojas: {
      Productos: [CAB_PRODUCTOS,
        ['0044', EAN_A, 'AGUA SAN LUIS 625', 12],
        ['55', EAN_B, 'COCA COLA 500', 6],
        ['66', EAN_C, 'MONSTER 473', 24]],
      Documentos: [CAB_DOCUMENTOS,
        ['2026-12-05', '14863524', 'T001-1', 'F001-1', '0044', 'AGUA', 5, 'CJ', ''],
        ['2026-12-05', '14863524', 'T001-2', 'F001-2', '55', 'COCA', 2, 'CJ', ''],
        ['2026-12-05', '14863524', 'T001-2', 'F001-2', '66', 'MONSTER', 1, 'CJ', ''],
        ['2026-12-05', '14863524', 'T001-2', 'F001-2', '77', 'SIN REGISTRO', 3, 'CJ', '']],
      Revisiones: [CAB_REVISIONES]
    }
  }, extra));
}

/* ---------- Guías XML ---------- */

test('parsearGuiaXml_ saca guía, OC, factura, fecha de traslado y productos', () => {
  const gs = crearEntorno();
  const g = gs.parsearGuiaXml_(xmlGuia({ lineas: [{ cod: '0044', desc: 'AGUA', cantidad: 5, unidad: 'CJ' }] }));
  assert.equal(g.guia, 'T001-123');
  assert.equal(g.oc, '14863524');
  assert.equal(g.factura, 'F001-999');
  assert.equal(g.fecha, '2026-12-05');
  assert.equal(g.lineas.length, 1);
  assert.deepEqual({ ...g.lineas[0] }, { cod: '0044', desc: 'AGUA', cantidad: 5, unidad: 'CJ' });
});

test('parsearGuiaXml_ rechaza una guía sin orden de compra', () => {
  const gs = crearEntorno();
  assert.throws(() => gs.parsearGuiaXml_(xmlGuia({ nota: 'sin datos', lineas: [{ cod: '1', desc: 'x', cantidad: 1 }] })),
    /orden de compra/);
});

test('parsearGuiaXml_ rechaza un XML que no es guía', () => {
  const gs = crearEntorno();
  assert.throws(() => gs.parsearGuiaXml_('<Invoice></Invoice>'), /DespatchAdvice/);
});

/* ---------- Códigos de barras ---------- */

test('eanValido_ y limpiarEan_', () => {
  const gs = crearEntorno();
  assert.equal(gs.eanValido_(EAN_A), true);
  assert.equal(gs.eanValido_('4006381333932'), false);
  assert.equal(gs.limpiarEan_('036000291452'), '0036000291452');   // UPC-A -> EAN-13
  assert.equal(gs.normCod_('0044'), '44');
});

/* ---------- Lector de OCR ---------- */

test('parsearOcrConformidad_ arma las filas de una tabla leída por filas y la fila Total', () => {
  const gs = crearEntorno();
  const texto = [
    'Nro OC Nro ASN Cod Barra Descrip Artic Un Env Un Rcb Rep Dif rcb',
    `14863524 ${EAN_A} AGUA SAN LUIS 625 60.00 60.00 0.00`,
    'P146REC01',
    `14863524 ${EAN_B} COCA COLA 500 12.00 6.00 -6.00`,
    'P146REC01',
    'Total: 72.00 66.00 -6.00'
  ].join('\n');
  const d = gs.parsearOcrConformidad_(texto);
  assert.equal(d.lineas.length, 2);
  assert.equal(d.lineas[0].ean, EAN_A);
  assert.equal(d.lineas[0].un_rcb, 60);
  assert.equal(d.lineas[1].un_rcb, 6);
  assert.equal(d.lineas[1].dif, -6);
  assert.equal(d.total_rcb, 66);
  assert.equal(gs.calidadOcr_(d), 1);
});

/* ---------- Comparación ---------- */

test('comparar multiplica por el factor y marca OK, FALTA, NO_INGRESADO, NO_FACTURADO y sin registro', () => {
  const gs = entornoConDatos();
  const r = gs.comparar('14863524', '2026-12-05', [
    { ean: EAN_A, cantidad: 60 },     // 5 x 12 = 60 -> OK
    { ean: EAN_B, cantidad: 6 },      // 2 x 6 = 12 -> FALTA
    { ean: '7750000000009', cantidad: 4 } // no está en guías -> NO_FACTURADO
  ], '');
  const por = {}; r.filas.forEach(f => { por[f.ean] = f; });
  assert.equal(por[EAN_A].estado, 'OK');
  assert.equal(por[EAN_B].estado, 'FALTA');
  assert.equal(por[EAN_B].diferencia, -6);
  assert.equal(por[EAN_C].estado, 'NO_INGRESADO');
  assert.equal(por['7750000000009'].estado, 'NO_FACTURADO');
  assert.equal(r.sinEan.length, 1);
  assert.equal(r.conforme, false);
  assert.equal(gs.__hojas.Revisiones.datos.length, 2, 'guarda la revisión');
});

test('comparar no confunde decimales: 3 x 0.1 es igual a 0.3', () => {
  const gs = crearEntorno({ hojas: {
    Productos: [CAB_PRODUCTOS, ['1', EAN_A, 'GRANEL', 0.1]],
    Documentos: [CAB_DOCUMENTOS, ['2026-12-05', '1', 'G1', 'F1', '1', 'GRANEL', 3, 'KG', '']],
    Revisiones: [CAB_REVISIONES]
  } });
  const r = gs.comparar('1', '2026-12-05', [{ ean: EAN_A, cantidad: 0.3 }], '');
  assert.equal(r.filas[0].estado, 'OK');
  assert.equal(r.conforme, true);
});

test('comparar entrega el resultado aunque el detalle no quepa en una celda del Sheet', () => {
  const prods = [CAB_PRODUCTOS], docs = [CAB_DOCUMENTOS], leidos = [];
  for (let i = 0; i < 400; i++) {
    // EAN de 8 dígitos válidos no importan aquí: comparar trabaja con los códigos tal cual
    const ean = String(7750000000000 + i);
    prods.push([String(1000 + i), ean, 'PRODUCTO DE PRUEBA CON UNA DESCRIPCION LARGA NUMERO ' + i, 1]);
    docs.push(['2026-12-05', '9', 'G9', 'F9', String(1000 + i), 'x', 1, 'UN', '']);
    leidos.push({ ean, cantidad: 1 });
  }
  const gs = crearEntorno({ hojas: { Productos: prods, Documentos: docs, Revisiones: [CAB_REVISIONES] } });
  const r = gs.comparar('9', '2026-12-05', leidos, '');
  assert.equal(r.filas.length, 400);
  assert.equal(r.conforme, true);
  assert.equal(gs.__hojas.Revisiones.datos.length, 2, 'igual guarda la revisión (con el detalle recortado)');
});

/* ---------- Lectura de fotos con IA ---------- */

function respuesta(codigo, cuerpo) {
  return { getResponseCode: () => codigo, getContentText: () => (typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo)) };
}

test('leerFoto: si Gemini devuelve un JSON roto, pasa a Claude en vez de dar la foto por vacía', () => {
  const llamadas = [];
  const gs = entornoConDatos({
    props: { IA_ORDEN: 'gemini,claude', GEMINI_API_KEY: 'g-key', CLAUDE_API_KEY: 'c-key' },
    fetch: (url, op) => {
      llamadas.push(url);
      if (/generativelanguage/.test(url)) {
        return respuesta(200, { candidates: [{ content: { parts: [{ text: '{"lineas":[{"ean":"77' }] } }] }); // cortado
      }
      return respuesta(200, { content: [{ type: 'text', text: JSON.stringify({ lineas: [
        { oc: '14863524', ean: EAN_A, descripcion: 'AGUA', un_env: 60, un_rcb: 60, dif: 0 }] }) }] });
    }
  });
  const r = gs.leerFoto('AAAA', 'image/jpeg', '');
  assert.equal(r.fuente, 'Claude');
  assert.equal(r.lineas.length, 1);
  assert.equal(r.lineas[0].cantidad, 60);
  assert.ok(llamadas.some(u => /anthropic/.test(u)), 'llamó a Claude');
});

test('leerFoto acepta cantidades con coma decimal ("15,00")', () => {
  const gs = entornoConDatos({
    props: { IA_ORDEN: 'claude', CLAUDE_API_KEY: 'c-key' },
    fetch: () => respuesta(200, { content: [{ type: 'text', text: JSON.stringify({ lineas: [
      { oc: '14863524', ean: EAN_A, descripcion: 'AGUA', un_env: '15,00', un_rcb: '15,00', dif: '0,00' }] }) }] })
  });
  const r = gs.leerFoto('AAAA', 'image/jpeg', '');
  assert.equal(r.lineas[0].cantidad, 15);
  assert.equal(r.lineas[0].dudosa, false);
});

test('la clave de Gemini va en la cabecera, no en la URL (no queda en registros)', () => {
  let urlUsada = '', cabeceras = {};
  const gs = entornoConDatos({
    props: { IA_ORDEN: 'gemini', GEMINI_API_KEY: 'g-key-secreta' },
    fetch: (url, op) => {
      urlUsada = url; cabeceras = op.headers || {};
      return respuesta(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ lineas: [
        { oc: '1', ean: EAN_A, un_env: 1, un_rcb: 1, dif: 0 }] }) }] } }] });
    }
  });
  gs.leerFoto('AAAA', 'image/jpeg', '');
  assert.ok(!/g-key-secreta/.test(urlUsada), 'la URL no lleva la clave');
  assert.equal(cabeceras['x-goog-api-key'], 'g-key-secreta');
});

/* ---------- PIN y funciones de administración ---------- */

test('PIN: rechaza el incorrecto y bloquea tras 5 intentos', () => {
  const gs = entornoConDatos({ props: { APP_PIN: '4321' } });
  assert.equal(gs.verificarPin('4321'), true);
  for (let i = 0; i < 5; i++) assert.throws(() => gs.verificarPin('0000'), /PIN_INVALIDO/);
  assert.throws(() => gs.verificarPin('4321'), /PIN_BLOQUEADO/);
  assert.throws(() => gs.comparar('14863524', '2026-12-05', [], '0000'), /PIN_/);
});

test('las funciones de administración no se pueden llamar desde la app web pública', () => {
  const anonimo = entornoConDatos({ usuarioActivo: '' });
  for (const fn of ['setup', 'instalarLecturaAutomatica', 'probarOcrDrive', 'probarClaude', 'probarGemini']) {
    assert.throws(() => anonimo[fn](), /editor/i, fn + ' debe estar protegida');
  }
  const dueno = entornoConDatos();
  assert.doesNotThrow(() => dueno.setup());
});

/* ---------- Hojas reales que fallaron en campo (texto del OCR guardado en OCR_Fallidos) ---------- */

const fs = require('fs');
const path = require('path');
const ocrReal = nombre => fs.readFileSync(path.join(__dirname, 'ocr', nombre), 'utf8');
const resumen = d => JSON.parse(JSON.stringify(d.lineas.map(l => [l.ean, l.un_env, l.un_rcb])));

test('OCR real: hoja de 12 filas agrupadas con Total 919/804', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f04_total919.txt'));
  assert.equal(d.lineas.length, 12);
  assert.equal(gs.calidadOcr_(d), 1);
  assert.equal(d.total_env, 919);
  assert.equal(d.total_rcb, 804);
  assert.deepEqual(resumen(d)[8], ['0070847038672', 24, 24]);   // Monster
});

test('OCR real: una sola fila con el Total pegado (1800) no toma el Total como Dif', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f05_1fila.txt'));
  assert.deepEqual(resumen(d), [['7750182008990', 1800, 1800]]);
  assert.equal(d.lineas[0].dif, 0);
  assert.equal(gs.calidadOcr_(d), 1);
});

test('OCR real: marcas de fin de fila cortadas (P146RE, P146R) y dígitos dudosos marcados', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f07_marcascortas.txt'));
  assert.equal(d.lineas.length, 14);
  assert.ok(gs.calidadOcr_(d) >= 0.8, 'el OCR alcanza: no hace falta gastar Gemini');
  assert.deepEqual(resumen(d)[13], ['7750182495301', 32, 32]);  // última fila (marca "P146R")
  assert.deepEqual(resumen(d)[3], ['7750182009409', 7, 0]);
  // filas donde el OCR leyó mal la diferencia ("8.00", "J.00") quedan sin cuadrar para revisarlas
  assert.equal(d.lineas.filter(l => Math.abs((l.un_rcb - l.un_env) - l.dif) > 0.001 || l.dif == null).length, 2);
});

test('OCR real: Total con un decimal ("-1320.0 0") y LPNs en otra línea', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f09_sintotal.txt'));
  assert.equal(d.lineas.length, 8);
  assert.equal(gs.calidadOcr_(d), 1);
  assert.equal(d.total_env, 3388);
  assert.equal(d.total_rcb, 2068);
});

test('OCR real: foto con dígitos mal leídos (6 por 8) no se acepta y pasa a Gemini', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f10_5filas.txt'));
  assert.equal(d.total_rcb, 192);
  assert.deepEqual(resumen(d)[0], ['7750182009119', 24, 0]);
  assert.deepEqual(resumen(d)[4], ['7750182003834', 60, 60]);
  assert.ok(gs.calidadOcr_(d) < 0.8);
});

test('OCR real: Total con los números en otro orden ("-1320.0", "3388.00", "2068.00")', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f12_total_desordenado.txt'));
  assert.equal(d.total_env, 3388);
  assert.equal(d.total_rcb, 2068);
  assert.deepEqual(resumen(d), [['7750182006958', 15, 15]]);
});

test('OCR real: OC 14903391 con el sello "RECIBIDO" encima (cada código con sus números)', () => {
  const gs = crearEntorno();
  const d = gs.parsearOcrConformidad_(ocrReal('f13_oc14903391_sello.txt'));
  const r = resumen(d);
  assert.equal(r.length, 14);
  assert.deepEqual(r[10], ['7750182009423', 4, 0]);    // Tripack SP+FN+FT KI: recibido 0
  assert.deepEqual(r[11], ['7750182000222', 72, 0]);   // Sprite 3 L
  assert.deepEqual(r[12], ['7750182007818', 12, 12]);  // Powerade Maracuyá: recibido 12
  assert.deepEqual(r[13], ['7750182008617', 36, 0]);   // Frugos 3pack
});

/* ---------- Segunda lectura de las observaciones ---------- */

const TRIPACK = '7750182009423', POWERADE_MAR = '7750182007818';
function respuestaGemini(lineas) {
  return respuesta(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ lineas }) }] } }] });
}

test('2.ª lectura: detecta el corrimiento de filas de la OC 14903391 (Tripack 12 / Powerade 0)', () => {
  const gs = entornoConDatos({
    props: { GEMINI_API_KEY: 'g' },
    fetch: () => respuestaGemini([
      { oc: '14903391', ean: TRIPACK, un_env: 4, un_rcb: 0, dif: -4 },
      { oc: '14903391', ean: POWERADE_MAR, un_env: 12, un_rcb: 12, dif: 0 }])
  });
  const primera = [{ ean: TRIPACK, cantidad: 12 }, { ean: POWERADE_MAR, cantidad: 0 }];   // lectura corrida
  const r = gs.confirmarObservaciones([{ b64: 'AAAA', mime: 'image/jpeg', fuente: 'OCR' }],
    primera, [TRIPACK, POWERADE_MAR], '', '14903391');
  assert.equal(r.disponible, true);
  assert.equal(r.confirmado, false);
  assert.deepEqual(JSON.parse(JSON.stringify(r.filas)), [
    { ean: TRIPACK, primera: 12, segunda: 0, coincide: false },
    { ean: POWERADE_MAR, primera: 0, segunda: 12, coincide: false }]);
});

test('2.ª lectura: confirma cuando ambas lecturas coinciden (un código no visto cuenta como 0)', () => {
  const gs = entornoConDatos({
    props: { GEMINI_API_KEY: 'g' },
    fetch: () => respuestaGemini([{ oc: '1', ean: POWERADE_MAR, un_env: 36, un_rcb: 0, dif: -36 }])
  });
  const r = gs.confirmarObservaciones([{ b64: 'AAAA', mime: 'image/jpeg', fuente: 'OCR' }],
    [{ ean: POWERADE_MAR, cantidad: 0 }], [POWERADE_MAR, EAN_C], '', '1');
  assert.equal(r.disponible, true);
  assert.equal(r.confirmado, true);
});

test('2.ª lectura: si Gemini no está disponible, avisa que no se pudo confirmar', () => {
  const gs = entornoConDatos({
    props: { GEMINI_API_KEY: 'g' },
    fetch: () => respuesta(429, 'RESOURCE_EXHAUSTED per day')
  });
  const r = gs.confirmarObservaciones([{ b64: 'AAAA', mime: 'image/jpeg', fuente: 'OCR' }],
    [{ ean: TRIPACK, cantidad: 12 }], [TRIPACK], '', '1');
  assert.equal(r.disponible, false);
  assert.equal(r.confirmado, false);
  assert.match(r.motivo, /Gemini/);
});

test('2.ª lectura: si la foto ya la leyó Gemini, usa otro lector (no repite Gemini)', () => {
  const urls = [];
  const gs = entornoConDatos({
    props: { GEMINI_API_KEY: 'g' },
    fetch: url => { urls.push(url); return respuestaGemini([]); }
  });
  const r = gs.confirmarObservaciones([{ b64: 'AAAA', mime: 'image/jpeg', fuente: 'Gemini' }],
    [{ ean: TRIPACK, cantidad: 12 }], [TRIPACK], '', '1');
  assert.ok(!urls.some(u => /generativelanguage/.test(u)), 'no vuelve a llamar a Gemini');
  assert.equal(r.disponible, false);   // sin Claude ni OCR en las pruebas: no hay segundo lector
});

test('2.ª lectura: exige el PIN', () => {
  const gs = entornoConDatos({ props: { APP_PIN: '4321' } });
  assert.throws(() => gs.confirmarObservaciones([], [], [], '0000', '1'), /PIN_/);
});
