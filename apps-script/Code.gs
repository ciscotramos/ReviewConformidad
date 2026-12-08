/**
 * Review Conformidad — Ruta Sur S.A.C. (v0.4)
 * Lee la foto de la conformidad de Plaza Vea con IA (Gemini), la cruza con
 * las guías de la orden de compra y marca faltantes, sobrantes y no ingresados.
 *
 * Hojas (se crean con setup()):
 *  - Productos     : COD_INTERNO | EAN | DESCRIPCION | FACTOR (unidades por paquete)
 *  - Documentos    : líneas de las guías, leídas solas de los XML del Drive
 *  - Revisiones    : registro de cada revisión hecha
 *  - XML_Procesados: control de qué XML del Drive ya se leyeron
 *
 * Propiedades del script (Configuración del proyecto > Propiedades):
 *  - IA_ORDEN       (opcional, por defecto "drive,gemini,claude": primero OCR gratis de Drive)
 *  - VISION_API_KEY (recomendado) clave de Google Cloud Vision. Si está puesta, Vision lee primero
 *                   (arma las filas por la posición de cada palabra) y los demás quedan de respaldo.
 *  - VISION_MAX_DIA (opcional, 60 por defecto) tope de fotos por día para Vision; al pasarlo usa los demás.
 *  - OCR_SPACE_API_KEY (recomendado, gratis y sin tarjeta: ocr.space/ocrapi) lector con la posición de
 *                   cada palabra; arma las filas por posición. Va antes del OCR de Drive.
 *  - CLAUDE_API_KEY (opcional, IA de pago, se saca en platform.claude.com)
 *  - CLAUDE_MODEL   (opcional, por defecto claude-haiku-5-5; más preciso: claude-sonnet-5-5)
 *  - GEMINI_API_KEY (IA de respaldo gratuita, se saca en aistudio.google.com)
 *  - XML_FOLDER_ID  (opcional, ya viene puesta la carpeta XML de Francisco)
 *  - GEMINI_MODEL   (opcional, por defecto gemini-2.5-flash)
 *  - GEMINI_MODEL_RESPALDO (opcional, modelo que se usa si el principal está saturado)
 *  - APP_PIN        (recomendado, PIN de acceso del transportista; vacío = sin PIN)
 *  - GUARDAR_FOTOS  (opcional, "si" por defecto): "no" deja de guardar cada foto leída en "Lecturas".
 *                   Las que fallan se guardan siempre en "OCR fallidos".
 *  - DIAS_FOTOS     (opcional, 30 por defecto): las fotos y filas de "Lecturas" y "OCR fallidos" con
 *                   más días que este se eliminan solas y por completo (sin pasar por la papelera).
 *  - SHEET_ID       (opcional, si el script no está dentro del Sheet)
 */

// Carpeta "XML" de Drive con las guías de Plaza Vea (se puede cambiar con la propiedad XML_FOLDER_ID).
const XML_FOLDER_ID_DEFECTO = '1jAzVKDg5lVxI_wKV7pvNGoidx98k0GvZ';

const HOJAS = {
  PRODUCTOS: 'Productos',
  DOCUMENTOS: 'Documentos',
  REVISIONES: 'Revisiones',
  PROCESADOS: 'XML_Procesados'
};

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('Review Conformidad')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------- PIN de acceso ---------- */

/**
 * Valida el PIN que manda la app. Tras 5 intentos fallidos se bloquea 15 minutos.
 * Si la propiedad APP_PIN está vacía, la app queda abierta.
 */
function validarPin_(pin) {
  const esperado = PropertiesService.getScriptProperties().getProperty('APP_PIN');
  if (!esperado) return;
  const cache = CacheService.getScriptCache();
  const fallos = Number(cache.get('pin_fallos') || 0);
  if (fallos >= 5) throw new Error('PIN_BLOQUEADO');
  if (String(pin || '') !== String(esperado)) {
    cache.put('pin_fallos', String(fallos + 1), 900);
    throw new Error('PIN_INVALIDO');
  }
}

/** La app lo llama al ingresar el PIN. */
function verificarPin(pin) {
  validarPin_(pin);
  CacheService.getScriptCache().remove('pin_fallos');
  return true;
}

/** Indica a la app si debe pedir PIN. */
function requierePin() {
  return !!PropertiesService.getScriptProperties().getProperty('APP_PIN');
}

/* ---------- Preparación ---------- */

/**
 * Las funciones sin "_" al final se pueden llamar desde la app web pública con google.script.run.
 * Las de administración solo deben correr desde el editor: allí el usuario activo es el dueño;
 * desde la web pública (cualquier usuario, ejecutar como Yo) el usuario activo llega vacío.
 */
function soloEditor_() {
  const activo = Session.getActiveUser().getEmail();
  if (!activo || activo !== Session.getEffectiveUser().getEmail()) {
    throw new Error('Esta función solo se ejecuta desde el editor de Apps Script.');
  }
}

function setup() {
  soloEditor_();
  setup_();
}

function setup_() {
  const ss = ss_();
  crearHoja_(ss, HOJAS.PRODUCTOS, ['COD_INTERNO', 'EAN', 'DESCRIPCION', 'FACTOR']);
  crearHoja_(ss, HOJAS.DOCUMENTOS, ['FECHA', 'ORDEN_COMPRA', 'GUIA', 'FACTURA',
    'COD_INTERNO', 'DESCRIPCION', 'CANTIDAD', 'UNIDAD', 'TRANSPORTE']);
  crearHoja_(ss, HOJAS.REVISIONES, ['FECHA_REVISION', 'ORDEN_COMPRA', 'GUIAS', 'ESTADO',
    'OK', 'FALTA', 'SOBRA', 'NO_INGRESADO', 'NO_FACTURADO', 'DETALLE_JSON']);
  crearHoja_(ss, HOJAS.PROCESADOS, ['FILE_ID', 'ARCHIVO', 'MODIFICADO', 'GUIA',
    'ORDEN_COMPRA', 'FECHA_REPARTO', 'ESTADO']);
  Logger.log('Hojas listas en: ' + ss.getUrl());
}

/**
 * Ejecutar UNA vez a mano: lee la carpeta cada 30 minutos, así cuando el
 * conductor abre la app las guías ya están cargadas.
 */
function instalarLecturaAutomatica() {
  soloEditor_();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sincronizarXmlDrive')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sincronizarXmlDrive').timeBased().everyMinutes(30).create();
  return sincronizarXmlDrive();
}

function crearHoja_(ss, nombre, cabecera) {
  let sh = ss.getSheetByName(nombre);
  if (!sh) sh = ss.insertSheet(nombre);
  // Siempre reescribe la cabecera: las columnas nuevas se agregan al final.
  sh.getRange(1, 1, 1, cabecera.length).setValues([cabecera]).setFontWeight('bold');
  sh.setFrozenRows(1);
}

/* ---------- Carga de guías desde la carpeta XML del Drive ---------- */

/**
 * Lee los XML nuevos o modificados de la carpeta de Drive y los guarda en
 * Documentos. Los ya leídos se saltan (control en XML_Procesados). La fecha
 * con la que se agrupa es la de inicio de traslado = día de reparto.
 */
function sincronizarXmlDrive() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { nuevas: 0, errores: [], ocupado: true };
  try {
    const idCarpeta = PropertiesService.getScriptProperties().getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO;
    if (!idCarpeta) throw new Error('Falta configurar XML_FOLDER_ID en las propiedades del script.');
    limpiarFotosAntiguas_();   // una vez al día; nunca detiene la lectura de XML
    const ss = ss_();
    if (!ss.getSheetByName(HOJAS.PROCESADOS)) setup_();
    const shP = ss.getSheetByName(HOJAS.PROCESADOS);

    const vistos = {};
    filas_(HOJAS.PROCESADOS).forEach(r => vistos[String(r.FILE_ID)] = String(r.MODIFICADO));

    const guias = [], registro = [], errores = [];
    const it = DriveApp.getFolderById(idCarpeta).getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (!/\.xml$/i.test(f.getName())) continue;
      const mod = String(f.getLastUpdated().getTime());
      if (vistos[f.getId()] === mod) continue;
      try {
        const g = parsearGuiaXml_(f.getBlob().getDataAsString('UTF-8'));
        guias.push(g);
        registro.push([f.getId(), f.getName(), mod, g.guia, g.oc, g.fecha, 'OK']);
      } catch (e) {
        errores.push(f.getName() + ': ' + e.message);
        registro.push([f.getId(), f.getName(), mod, '', '', '', 'ERROR: ' + e.message]);
      }
    }
    if (guias.length) guardarGuias_(guias);
    if (registro.length) {
      // Quita registros viejos de archivos que se volvieron a leer.
      const ids = registro.map(r => r[0]);
      if (shP.getLastRow() > 1) {
        const v = shP.getRange(2, 1, shP.getLastRow() - 1, 1).getValues();
        for (let i = v.length - 1; i >= 0; i--) if (ids.indexOf(String(v[i][0])) >= 0) shP.deleteRow(i + 2);
      }
      shP.getRange(shP.getLastRow() + 1, 1, registro.length, registro[0].length).setValues(registro);
    }
    return { nuevas: guias.length, errores };
  } finally {
    lock.releaseLock();
  }
}

/** Guarda las guías en Documentos; si una guía ya estaba, la reemplaza. */
function guardarGuias_(guias) {
  const sh = ss_().getSheetByName(HOJAS.DOCUMENTOS);
  const ids = guias.map(g => g.guia);
  // Borra líneas anteriores de esas mismas guías (de abajo hacia arriba).
  if (sh.getLastRow() > 1) {
    const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const col = cab.indexOf('GUIA') + 1;
    const vals = sh.getRange(2, col, sh.getLastRow() - 1, 1).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      if (ids.indexOf(String(vals[i][0]).trim()) >= 0) sh.deleteRow(i + 2);
    }
  }

  const filas = [];
  guias.forEach(g => g.lineas.forEach(l => filas.push([
    g.fecha, g.oc, g.guia, g.factura, "'" + l.cod, l.desc, l.cantidad, l.unidad, g.transporte
  ])));
  sh.getRange(sh.getLastRow() + 1, 1, filas.length, filas[0].length).setValues(filas);
  sh.getRange(2, 1, sh.getLastRow() - 1, 1).setNumberFormat('yyyy-mm-dd');
}

function parsearGuiaXml_(xml) {
  const txt = s => (s || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
  const tag = (src, nombre) => {
    const m = src.match(new RegExp('<' + nombre + '\\b[^>]*>([\\s\\S]*?)</' + nombre + '>'));
    return m ? txt(m[1]) : '';
  };
  if (!/<DespatchAdvice\b/.test(xml)) throw new Error('no es una guía de remisión (DespatchAdvice).');

  // Cabecera: lo que va antes de la primera línea de detalle.
  const cab = xml.split('<cac:DespatchLine>')[0].replace(/<ext:UBLExtensions>[\s\S]*?<\/ext:UBLExtensions>/, '');
  const guia = tag(cab, 'cbc:ID');
  const nota = tag(cab, 'cbc:Note');
  const oc = (nota.match(/ORDEN\s+DE\s+COMPRA\s*:?\s*([\w-]+)/i) || [])[1] || '';
  const factura = (nota.match(/FACTURA\s*:?\s*([\w-]+)/i) || [])[1] || '';
  // Día de entrega = fecha de inicio de traslado; si no hay, fecha de emisión.
  const fecha = tag(cab, 'cbc:StartDate') || tag(cab, 'cbc:IssueDate');
  const transporte = (xml.match(/name="NroTransporte"><!\[CDATA\[([^\]]*)\]\]>/) || [])[1] || '';
  if (!oc) throw new Error('la guía ' + guia + ' no trae número de orden de compra en la nota.');

  const lineas = [];
  const re = /<cac:DespatchLine>([\s\S]*?)<\/cac:DespatchLine>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const q = b.match(/<cbc:DeliveredQuantity\b[^>]*unitCode="([^"]*)"[^>]*>([^<]*)</);
    const cod = tag(tag(b, 'cac:SellersItemIdentification'), 'cbc:ID');
    lineas.push({
      cod,
      desc: tag(b, 'cbc:Description').split('@#@')[0].trim(),
      cantidad: q ? Number(q[2]) : 0,
      unidad: q ? q[1] : ''
    });
  }
  if (!lineas.length) throw new Error('la guía ' + guia + ' no tiene productos.');
  return { guia, oc, factura, fecha, transporte, lineas };
}

/** Código interno sin ceros a la izquierda: "0044" y 44 son el mismo producto. */
function normCod_(v) {
  return String(v == null ? '' : v).trim().replace(/^0+(?=\d)/, '');
}

function ss_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const activo = SpreadsheetApp.getActive();
  if (activo) return activo;
  // Proyecto independiente (no creado desde un Sheet): crea su propia hoja una vez.
  const nuevo = SpreadsheetApp.create('Review Conformidad - Datos');
  props.setProperty('SHEET_ID', nuevo.getId());
  Logger.log('Hoja creada: ' + nuevo.getUrl());
  return nuevo;
}

function filas_(nombre) {
  const sh = ss_().getSheetByName(nombre);
  if (!sh || sh.getLastRow() < 2) return [];
  const datos = sh.getDataRange().getValues();
  const cab = datos.shift().map(c => String(c).trim().toUpperCase());
  return datos.map(f => {
    const o = {};
    cab.forEach((c, i) => o[c] = f[i]);
    return o;
  });
}

/* ---------- Órdenes de compra (agrupan guías y facturas) ---------- */

/** Lista las órdenes de compra de una fecha (por defecto hoy). */
function listarOrdenes(fecha, pin) {
  validarPin_(pin);
  // Lee XML nuevos del Drive antes de listar (rápido si no hay nada nuevo).
  try { sincronizarXmlDrive(); }
  catch (e) {
    if (/XML_FOLDER_ID/.test(e.message)) throw e;
    console.error('No se pudieron leer los XML nuevos del Drive: ' + e.message);
  }
  const dia = fecha || Utilities.formatDate(new Date(), 'America/Lima', 'yyyy-MM-dd');
  const ocs = {};
  const { porCod } = mapaProductos_();
  filas_(HOJAS.DOCUMENTOS).forEach(r => {
    const oc = String(r.ORDEN_COMPRA).trim();
    if (!oc || fechaTxt_(r.FECHA) !== dia) return;
    if (!ocs[oc]) ocs[oc] = { oc, fecha: dia, guias: [], facturas: [], lineas: 0, sinRegistro: [] };
    const cod = normCod_(r.COD_INTERNO), p = porCod[cod];
    if (!p || !p.ean) ocs[oc].sinRegistro.push({ cod, desc: String(r.DESCRIPCION || '').trim(),
      cantidad: Number(r.CANTIDAD) || 0, unidad: String(r.UNIDAD || ''), guia: String(r.GUIA || '') });
    const g = String(r.GUIA || '').trim(), f = String(r.FACTURA || '').trim();
    if (g && ocs[oc].guias.indexOf(g) < 0) ocs[oc].guias.push(g);
    if (f && ocs[oc].facturas.indexOf(f) < 0) ocs[oc].facturas.push(f);
    ocs[oc].lineas++;
  });
  return Object.values(ocs).sort((a, b) => a.oc.localeCompare(b.oc));
}

function fechaTxt_(f) {
  if (f instanceof Date) return Utilities.formatDate(f, 'America/Lima', 'yyyy-MM-dd');
  return String(f || '');
}

function mapaProductos_() {
  const porCod = {}, porEan = {};
  filas_(HOJAS.PRODUCTOS).forEach(r => {
    const cod = normCod_(r.COD_INTERNO);
    const ean = limpiarEan_(r.EAN);
    const p = {
      cod, ean,
      desc: String(r.DESCRIPCION || '').trim(),
      factor: Number(r.FACTOR) || 1
    };
    if (cod) porCod[cod] = p;
    if (ean) porEan[ean] = p;
  });
  return { porCod, porEan };
}

/* ---------- Lectura de la foto con IA ---------- */

/** La app lo llama por cada foto. oc (opcional) es la orden elegida, solo para el registro. */
function leerFoto(base64, mime, pin, oc, local) {
  validarPin_(pin);
  return leerFotoInterna_(base64, mime, null, oc, local);
}

function promptConformidad_() {
  return (
    'Esta es la foto de una página de la constancia de recepción (conformidad) de SPSA / ' +
    'Plaza Vea en Perú. Es una tabla con columnas: Nro OC, Nro ASN, Nro Docto, Cod Barra, ' +
    'Descrip Artic, Un Env (pedido de tienda), Un Rcb (unidades recibidas), Rep Dif rcb, LPNs Rcb, Verificada Usuario.\n' +
    'Extrae TODAS las filas de productos de la tabla, de arriba abajo, sin saltar ninguna. ' +
    'Por cada fila devuelve:\n' +
    '- "oc": el Nro OC (solo dígitos)\n' +
    '- "ean": el Cod Barra exacto (solo dígitos, normalmente 13)\n' +
    '- "descripcion": Descrip Artic tal como aparece\n' +
    '- "un_env": número de la columna Un Env\n' +
    '- "un_rcb": número de la columna Un Rcb (unidades recibidas)\n' +
    '- "dif": número de la columna Rep Dif rcb (puede ser negativo)\n' +
    'No confundas Un Env con Un Rcb: son columnas distintas y pueden tener valores distintos ' +
    '(por ejemplo Un Env 21.00 y Un Rcb 0.00). Ignora encabezados, Observaciones, firmas y pie de página. ' +
    'Si un dígito del código de barras no se lee con claridad, pon "?" en su lugar; no lo adivines. ' +
    'Si un número no se lee, pon null. Además devuelve "pagina" con el número de "Página N" si se ve.\n' +
    'La fila "Total:" NO es un producto: no la pongas en "lineas". Si aparece, devuelve sus números ' +
    'en "total_env" y "total_rcb" (si no aparece en esta foto, pon null).\n' +
    'Devuelve solo JSON: {"pagina":1,"total_env":null,"total_rcb":null,"lineas":[{"oc":"14863524",' +
    '"ean":"7750182001199","descripcion":"SAN LUIS AGUA CON GAS BT 625 ML","un_env":15,"un_rcb":15,"dif":0}]}');
}

/**
 * Lee una foto. ordenForzado (opcional) es la lista de lectores a usar, por ejemplo ['gemini', 'claude']
 * para la segunda lectura; si no se da, se usa IA_ORDEN. Cada lectura se guarda (foto y texto) para
 * poder revisar después cualquier caso.
 */
function leerFotoInterna_(base64, mime, ordenForzado, oc, local) {
  const props = PropertiesService.getScriptProperties();
  mime = mime || 'image/jpeg';
  // Orden de lectura: lector del celular (APK) -> Vision -> OCR de Drive -> Gemini -> Claude.
  const lectura = leerConIA_(props, promptConformidad_(), base64, mime, ordenForzado, local);
  guardarLectura_(base64, mime, oc, lectura.fuente + (ordenForzado ? ' (2.ª lectura)' : ''),
    lectura.textoOcr || JSON.stringify(lectura.datos));
  const datos = lectura.datos;
  const lineas = datos.lineas;
  const num = numero_;

  const { porEan } = mapaProductos_();
  const ocs = [];
  const salida = lineas.map(l => {
    const crudo = String(l.ean || '').replace(/[^\d?]/g, '');
    const ean = crudo.indexOf('?') >= 0 ? crudo : limpiarEan_(crudo);
    const oc = String(l.oc || '').replace(/\D/g, '');
    if (oc && ocs.indexOf(oc) < 0) ocs.push(oc);
    const p = porEan[ean];
    const rcb = num(l.un_rcb !== undefined ? l.un_rcb : l.cantidad);
    const env = num(l.un_env);
    const dif = num(l.dif);
    return {
      ean, oc,
      descripcion: p ? p.desc : String(l.descripcion || ''),
      descripcionFoto: String(l.descripcion || ''),
      cantidad: rcb,            // lo que cuenta: unidades RECIBIDAS (Un Rcb)
      enviado: env,             // Un Env = pedido original de la tienda (referencia)
      // Revisión cruzada: Un Rcb - Un Env debería ser igual a Rep Dif.
      dudosa: rcb === null || (env !== null && dif !== null && Math.abs((rcb - env) - dif) > 0.001),
      eanValido: eanValido_(ean),
      conocido: !!p
    };
  });
  return { pagina: datos.pagina || null, ocs, fuente: lectura.fuente, lineas: salida.filter(l => l.ean || l.descripcionFoto),
    totalRcb: num(datos.total_rcb), totalEnv: num(datos.total_env) };
}

/* ---------- Proveedores de IA ---------- */

/**
 * Prueba los lectores en orden (propiedad IA_ORDEN, por defecto "drive,gemini,claude") y devuelve
 * { texto (JSON), fuente } del primero que responda bien. Las IA sin clave configurada se saltan.
 * El OCR de Drive solo se acepta si al menos el 80 % de las filas cuadran (Rcb − Env = Dif);
 * si no, pasa a la siguiente opción.
 */
function leerConIA_(props, prompt, base64, mime, ordenForzado, local) {
  const orden = (ordenForzado ||
    (props.getProperty('IA_ORDEN') || 'drive,gemini,claude').toLowerCase().split(',').map(s => s.trim())).slice();
  // La APK ya leyó la foto en el celular (ML Kit, gratis): se intenta primero con esas palabras y sus posiciones
  if (!ordenForzado && local) orden.unshift('mlkit');
  // Con clave de Cloud Vision, Vision lee primero (salvo que IA_ORDEN ya diga dónde va)
  if (!ordenForzado && props.getProperty('VISION_API_KEY') && orden.indexOf('vision') < 0) orden.unshift('vision');
  // Con clave de OCR.space (gratis), va antes del OCR de Drive
  if (!ordenForzado && props.getProperty('OCR_SPACE_API_KEY') && orden.indexOf('ocrspace') < 0) {
    const iDrive = orden.indexOf('drive');
    orden.splice(iDrive >= 0 ? iDrive : orden.length, 0, 'ocrspace');
  }
  const errores = [];
  for (const ia of orden) {
    try {
      if (ia === 'mlkit') {
        let filas = '';
        try { filas = limpiarNumerosOcr_(visionAFilas_(JSON.parse(local))); } catch (e) { filas = ''; }
        const d = parsearOcrConformidad_(filas);
        const q = d.lineas.length ? calidadOcr_(d) : 0;
        if (!d.lineas.length || q < 0.8) {
          const motivo = 'ML Kit: ' + d.lineas.length + ' filas, ' + Math.round(q * 100) + ' % cuadran';
          guardarFalloOcr_(base64, mime, filas, motivo);
          throw new Error('no logró leer bien la tabla (' + motivo + ').');
        }
        if (d.total_rcb == null && /\btota[l1I]\b/i.test(filas)) {
          guardarFalloOcr_(base64, mime, filas, 'ML Kit: sin número de Total (' + d.lineas.length + ' filas leídas bien)');
        }
        return { datos: d, fuente: 'ML Kit', textoOcr: filas };
      }
      if (ia === 'ocrspace') {
        if (!props.getProperty('OCR_SPACE_API_KEY')) continue;
        // Motores de OCR.space a probar, en orden (propiedad OCR_SPACE_MOTOR, por defecto "2,1"): si el
        // primero no arma bien la tabla, se prueba el siguiente y se queda el mejor resultado.
        const motores = String(props.getProperty('OCR_SPACE_MOTOR') || '2,1').split(',').map(x => x.trim()).filter(Boolean);
        let o = { filas: '', texto: '' }, mejor = null, errMotor = null;
        for (const m of motores) {
          let oo;
          try { oo = ocrSpace_(base64, mime, props, m); } catch (e) { errMotor = e; continue; }
          const op = [oo.filas, oo.texto].filter(Boolean).map(t => {
            const d = parsearOcrConformidad_(t); return { t, d, q: d.lineas.length ? calidadOcr_(d) : 0, m };
          }).sort((a, b) => b.q - a.q || b.d.lineas.length - a.d.lineas.length)[0];
          if (op && (!mejor || op.q > mejor.q || (op.q === mejor.q && op.d.lineas.length > mejor.d.lineas.length))) { mejor = op; o = oo; }
          if (mejor && mejor.q >= 0.8 && mejor.d.lineas.length) break;
        }
        if (!mejor && errMotor) throw errMotor;
        if (!mejor || !mejor.d.lineas.length || mejor.q < 0.8) {
          const motivo = 'OCR.space: ' + (mejor ? mejor.d.lineas.length : 0) + ' filas, ' + Math.round((mejor ? mejor.q : 0) * 100) + ' % cuadran';
          guardarFalloOcr_(base64, mime, (o.filas || '') + '\n\n----- texto de OCR.space -----\n' + (o.texto || ''), motivo);
          throw new Error('no logró leer bien la tabla (' + motivo + ').');
        }
        if (mejor.d.total_rcb == null && /\btota[l1I]\b/i.test(mejor.t)) {
          guardarFalloOcr_(base64, mime, mejor.t, 'OCR.space: sin número de Total (' + mejor.d.lineas.length + ' filas leídas bien)');
        }
        return { datos: mejor.d, fuente: 'OCR.space', textoOcr: '[motor ' + mejor.m + ']\n' + mejor.t };
      }
      if (ia === 'vision') {
        if (!props.getProperty('VISION_API_KEY')) continue;
        const v = ocrVision_(base64, props);
        // Se prueba el texto armado por filas y, si sale peor, el orden propio de Vision
        const opciones = [v.filas, v.texto].filter(Boolean).map(t => {
          const d = parsearOcrConformidad_(t); return { t, d, q: d.lineas.length ? calidadOcr_(d) : 0 };
        }).sort((a, b) => b.q - a.q || b.d.lineas.length - a.d.lineas.length);
        const mejor = opciones[0];
        if (!mejor || !mejor.d.lineas.length || mejor.q < 0.8) {
          const motivo = 'Vision: ' + (mejor ? mejor.d.lineas.length : 0) + ' filas, ' + Math.round((mejor ? mejor.q : 0) * 100) + ' % cuadran';
          guardarFalloOcr_(base64, mime, (v.filas || '') + '\n\n----- orden de Vision -----\n' + (v.texto || ''), motivo);
          throw new Error('no logró leer bien la tabla (' + motivo + ').');
        }
        if (mejor.d.total_rcb == null && /\btota[l1I]\b/i.test(mejor.t)) {
          guardarFalloOcr_(base64, mime, mejor.t, 'Vision: sin número de Total (' + mejor.d.lineas.length + ' filas leídas bien)');
        }
        return { datos: mejor.d, fuente: 'Vision', textoOcr: mejor.t };
      }
      if (ia === 'drive') {
        const textoOcr = ocrDrive_(base64, mime);
        const datos = parsearOcrConformidad_(textoOcr);
        const calidad = calidadOcr_(datos);
        if (!datos.lineas.length || calidad < 0.8) {
          const motivo = datos.lineas.length + ' filas, ' + Math.round(calidad * 100) + ' % cuadran';
          guardarFalloOcr_(base64, mime, textoOcr, motivo);
          throw new Error('no logró leer bien la tabla (' + motivo + ').');
        }
        // La hoja dice "Total" pero no se pudo sacar su número: se guarda el texto para revisarlo
        if (datos.total_rcb == null && /\btota[l1I]\b/i.test(textoOcr)) {
          guardarFalloOcr_(base64, mime, textoOcr, 'sin número de Total (' + datos.lineas.length + ' filas leídas bien)');
        }
        return { datos, fuente: 'OCR', textoOcr };
      }
      if (ia === 'claude') {
        const key = props.getProperty('CLAUDE_API_KEY');
        if (!key) continue;
        const modelo = props.getProperty('CLAUDE_MODEL') || 'claude-haiku-5-5';
        return { datos: respuestaIA_(llamarClaude_(key, modelo, prompt, base64, mime)), fuente: 'Claude' };
      }
      if (ia === 'gemini') {
        const key = props.getProperty('GEMINI_API_KEY');
        if (!key) continue;
        if (CacheService.getScriptCache().get('gemini_agotado')) {
          throw new Error('Cuota gratuita diaria de Gemini agotada (se reinicia de madrugada).');
        }
        const modelo = props.getProperty('GEMINI_MODEL') || 'gemini-2.5-flash';
        const respaldo = props.getProperty('GEMINI_MODEL_RESPALDO') || 'gemini-2.5-flash';
        const cuerpo = {
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' }
        };
        const json = llamarGemini_(key, [modelo, respaldo], cuerpo);
        const cand = (json.candidates || [])[0] || {};
        if (cand.finishReason && cand.finishReason !== 'STOP') {
          throw new Error('respuesta incompleta (' + cand.finishReason + ').');
        }
        return { datos: respuestaIA_((cand.content || {}).parts?.map(p => p.text || '').join('') || ''), fuente: 'Gemini' };
      }
    } catch (e) {
      console.warn('Lector ' + ia + ' falló: ' + e.message);
      const nombre = { mlkit: 'ML Kit', vision: 'Vision', ocrspace: 'OCR.space', drive: 'OCR', gemini: 'Gemini', claude: 'Claude' }[ia] || ia;
      errores.push(nombre + ': ' + e.message);
    }
  }
  if (!errores.length) throw new Error('No hay ningún lector configurado para las fotos. Agrega VISION_API_KEY, GEMINI_API_KEY o CLAUDE_API_KEY en las propiedades del script.');
  // Mostrar lo que pasó con cada lector, no solo el último
  throw new Error(errores.join(' | '));
}

/**
 * Llama a Claude (API de Anthropic) con la foto. Reintenta si está saturado (529/500/429).
 * Si no hay saldo o la clave es inválida, lanza error para pasar a la siguiente IA.
 */
function llamarClaude_(key, modelo, prompt, base64, mime) {
  const cuerpo = {
    model: modelo,
    max_tokens: 8000,
    temperature: 0,
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } },
      { type: 'text', text: prompt + '\nResponde únicamente con el JSON, sin texto adicional ni bloques de código.' }
    ]}]
  };
  const esperas = [2000, 5000, 10000];
  let ultimo = '';
  for (let intento = 0; intento <= esperas.length; intento++) {
    const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(cuerpo)
    });
    const codigo = resp.getResponseCode();
    if (codigo === 200) {
      const j = JSON.parse(resp.getContentText());
      return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    }
    ultimo = codigo;
    const detalle = resp.getContentText().slice(0, 300);
    console.warn('Claude ' + modelo + ' respondió ' + codigo + ': ' + detalle);
    if (codigo === 400 && /credit|balance|saldo/i.test(detalle)) throw new Error('Claude sin saldo de créditos.');
    if ([429, 500, 529].indexOf(codigo) < 0) break;
    if (intento < esperas.length) Utilities.sleep(esperas[intento]);
  }
  if (ultimo === 401) throw new Error('La clave de Claude no es válida.');
  if (ultimo === 529 || ultimo === 500) throw new Error('Claude está saturado en este momento.');
  if (ultimo === 429) throw new Error('Claude: se alcanzó el límite de consultas.');
  throw new Error('Claude no respondió bien (' + ultimo + ').');
}

/* ---------- OCR de Google Drive (gratis) ---------- */

/**
 * Guarda la foto y el texto del OCR cuando la lectura falla, para poder ajustar el lector:
 * hoja "OCR_Fallidos" del Sheet y carpeta "OCR fallidos" dentro de la carpeta de los XML.
 */
function guardarFalloOcr_(base64, mime, textoOcr, motivo) {
  try {
    const idCarpeta = PropertiesService.getScriptProperties().getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO;
    const padre = DriveApp.getFolderById(idCarpeta);
    const sub = padre.getFoldersByName('OCR fallidos');
    const carpeta = sub.hasNext() ? sub.next() : padre.createFolder('OCR fallidos');
    const nombre = 'fallo_' + Utilities.formatDate(new Date(), 'America/Lima', 'yyyyMMdd_HHmmss') + '_' +
      Math.floor(Math.random() * 1000) + (/png/.test(mime) ? '.png' : '.jpg');
    const foto = carpeta.createFile(Utilities.newBlob(Utilities.base64Decode(base64), mime, nombre));
    const ss = ss_();
    let sh = ss.getSheetByName('OCR_Fallidos');
    if (!sh) {
      sh = ss.insertSheet('OCR_Fallidos');
      sh.appendRow(['FECHA', 'MOTIVO', 'FOTO', 'FOTO_ID', 'TEXTO_OCR']);
      sh.getRange(1, 1, 1, 5).setFontWeight('bold'); sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), motivo, nombre, foto.getId(), String(textoOcr || '').slice(0, 45000)]);
  } catch (e) {
    console.warn('No se pudo guardar el fallo del OCR: ' + e.message);
  }
}

/**
 * Guarda la foto y el texto de CADA lectura (hoja "Lecturas" y carpeta "Lecturas" dentro de la
 * carpeta de los XML). Si una lectura sale mal en campo, así se puede reproducir el caso exacto.
 * Si no se puede guardar, la lectura sigue igual (solo queda el aviso en el registro).
 */
/**
 * Elimina por completo (sin papelera) las fotos de "Lecturas" y "OCR fallidos" con más de DIAS_FOTOS
 * días (30 por defecto) y sus filas en las hojas del mismo nombre. Corre sola con la revisión
 * automática de XML, como máximo una vez al día. Nunca lanza error.
 */
function limpiarFotosAntiguas_(forzar) {
  try {
    const props = PropertiesService.getScriptProperties();
    const hoy = Utilities.formatDate(new Date(), 'America/Lima', 'yyyy-MM-dd');
    if (!forzar && props.getProperty('ULTIMA_LIMPIEZA') === hoy) return { fotos: 0, filas: 0 };
    const dias = Math.max(1, Number(props.getProperty('DIAS_FOTOS')) || 30);
    const limite = new Date(Date.now() - dias * 86400000);
    const padre = DriveApp.getFolderById(props.getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO);
    const token = ScriptApp.getOAuthToken();
    const inicio = Date.now();
    let fotos = 0, filas = 0, pendiente = false;

    ['Lecturas', 'OCR fallidos'].forEach(nombre => {
      const it = padre.getFoldersByName(nombre);
      if (!it.hasNext()) return;
      const archivos = it.next().getFiles();
      while (archivos.hasNext()) {
        if (Date.now() - inicio > 120000) { pendiente = true; break; }   // sigue mañana
        const f = archivos.next();
        if (f.getDateCreated() >= limite) continue;
        // DELETE de la API de Drive: borrado definitivo, no va a la papelera
        const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + f.getId(), {
          method: 'delete', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
        });
        if (r.getResponseCode() < 300) fotos++;
      }
    });

    // Filas viejas de las hojas (columna A = fecha; están en orden de llegada)
    const ss = ss_();
    ['Lecturas', 'OCR_Fallidos'].forEach(nombre => {
      const sh = ss.getSheetByName(nombre);
      if (!sh || sh.getLastRow() < 2) return;
      const fechas = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
      let n = 0;
      while (n < fechas.length && fechas[n][0] instanceof Date && fechas[n][0] < limite) n++;
      if (n) { sh.deleteRows(2, n); filas += n; }
    });

    if (!pendiente) props.setProperty('ULTIMA_LIMPIEZA', hoy);
    console.log('Limpieza de fotos: ' + fotos + ' fotos y ' + filas + ' filas eliminadas (más de ' + dias + ' días).');
    return { fotos, filas };
  } catch (e) {
    console.error('No se pudo limpiar las fotos antiguas: ' + e.message);
    return { fotos: 0, filas: 0, error: e.message };
  }
}

/** Para probar desde el editor: ejecuta la limpieza ahora y muestra cuánto borró. */
function limpiarFotosAhora() {
  soloEditor_();
  console.log(JSON.stringify(limpiarFotosAntiguas_(true)));
}

function guardarLectura_(base64, mime, oc, fuente, texto) {
  if (String(PropertiesService.getScriptProperties().getProperty('GUARDAR_FOTOS') || 'si').trim().toLowerCase() === 'no') return;
  try {
    const idCarpeta = PropertiesService.getScriptProperties().getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO;
    const padre = DriveApp.getFolderById(idCarpeta);
    const sub = padre.getFoldersByName('Lecturas');
    const carpeta = sub.hasNext() ? sub.next() : padre.createFolder('Lecturas');
    const nombre = 'oc' + (oc || 'x') + '_' + Utilities.formatDate(new Date(), 'America/Lima', 'yyyyMMdd_HHmmss') + '_' +
      Math.floor(Math.random() * 1000) + (/png/.test(mime) ? '.png' : '.jpg');
    const foto = carpeta.createFile(Utilities.newBlob(Utilities.base64Decode(base64), mime, nombre));
    const ss = ss_();
    let sh = ss.getSheetByName('Lecturas');
    if (!sh) {
      sh = ss.insertSheet('Lecturas');
      sh.appendRow(['FECHA', 'ORDEN_COMPRA', 'FUENTE', 'FOTO', 'FOTO_ID', 'TEXTO']);
      sh.getRange(1, 1, 1, 6).setFontWeight('bold'); sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), String(oc || ''), fuente, nombre, foto.getId(), String(texto || '').slice(0, 45000)]);
  } catch (e) {
    console.error('No se pudo guardar la lectura: ' + e.message);
  }
}

/* ---------- Segunda lectura de las filas con observaciones ---------- */

/**
 * La app lo llama cuando la comparación tiene observaciones. Vuelve a leer las fotos con OTRO lector
 * (por defecto Gemini; si la foto ya la leyó Gemini, Claude o el OCR) y compara, solo para los
 * códigos observados, lo recibido según cada lectura.
 *  fotos      : [{ b64, mime, fuente }]   fuente = lector que leyó la foto la primera vez
 *  leidos     : [{ ean, cantidad }]       primera lectura (lo que se comparó)
 *  observados : [ean]                     códigos con observación
 * Devuelve { disponible, confirmado, filas: [{ ean, primera, segunda, coincide }], motivo }.
 * Si no hay segundo lector disponible (sin clave, cuota agotada), disponible = false: la app debe
 * pedir al transportista que verifique esas filas en la hoja antes de retirarse.
 */
function confirmarObservaciones(fotos, leidos, observados, pin, oc) {
  validarPin_(pin);
  const segunda = [];
  try {
    (fotos || []).forEach(f => {
      const otros = ['gemini', 'claude', 'vision', 'ocrspace', 'drive'].filter(x => x !== { Vision: 'vision', 'OCR.space': 'ocrspace', OCR: 'drive', Gemini: 'gemini', Claude: 'claude' }[f.fuente]);   // ML Kit: se relee con los demás
      const r = leerFotoInterna_(f.b64, f.mime, otros, oc);
      r.lineas.forEach(l => segunda.push({ ean: l.ean, cantidad: l.cantidad }));
    });
  } catch (e) {
    return { disponible: false, confirmado: false, filas: [], motivo: e.message };
  }
  return contrastarLecturas_(leidos, segunda, observados);
}

/**
 * 2.ª lectura de UNA foto con un lector distinto al de la 1.ª. La app llama a esta función por cada
 * foto que tiene observaciones, varias a la vez, para que no tarde ni pase el límite de 6 minutos de
 * Apps Script. Primero el OCR de Drive (rápido y gratis); Gemini y Claude solo si los otros fallan.
 */
function segundaLectura(b64, mime, fuente, pin, oc) {
  validarPin_(pin);
  const primero = { Vision: 'vision', 'OCR.space': 'ocrspace', OCR: 'drive', Gemini: 'gemini', Claude: 'claude' }[fuente];
  const otros = ['drive', 'ocrspace', 'vision', 'gemini', 'claude'].filter(x => x !== primero);
  const r = leerFotoInterna_(b64, mime, otros, oc);
  return { fuente: r.fuente, lineas: r.lineas.map(l => ({ ean: l.ean, cantidad: l.cantidad })) };
}

/** Compara dos lecturas solo en los códigos indicados. */
function contrastarLecturas_(primera, segunda, eans) {
  const suma = lista => {
    const m = {};
    (lista || []).forEach(l => {
      const e = limpiarEan_(l.ean);
      if (!e) return;
      m[e] = redondear_((m[e] || 0) + (numero_(l.cantidad) || 0));
    });
    return m;
  };
  const a = suma(primera), b = suma(segunda);
  const filas = (eans || []).map(x => {
    const e = limpiarEan_(x);
    const p = e in a ? a[e] : null, q = e in b ? b[e] : null;
    // Un código que una lectura no vio cuenta como 0 recibidos en esa lectura
    const coincide = Math.abs((p || 0) - (q || 0)) < 0.001;
    return { ean: e, primera: p, segunda: q, coincide };
  });
  return { disponible: true, confirmado: filas.every(f => f.coincide), filas };
}

/**
 * No se ejecuta nunca. Solo existe para que Apps Script pida el permiso completo de Drive
 * (crear y borrar archivos), que necesita el OCR. Sin esto solo pide "ver" Drive y el OCR da 403.
 */
function permisoDriveCompleto_() {
  DriveApp.createFile('permiso', 'x').setTrashed(true);
}

/**
 * Sube la foto a Drive convirtiéndola en documento de Google (Drive aplica OCR),
 * exporta el texto y borra el documento temporal.
 */
/**
 * Arma el texto de la hoja FILA POR FILA a partir de la respuesta de Cloud Vision, usando la posición
 * de cada palabra. Funciona aunque la foto esté de costado o un poco torcida: primero se calcula hacia
 * dónde corre el texto y se "endereza"; luego se juntan en una misma línea las palabras que están a la
 * misma altura, en orden de izquierda a derecha.
 */
function visionAFilas_(resp) {
  const r = (resp.responses || [resp])[0] || {};
  const pal = [];
  ((r.fullTextAnnotation || {}).pages || []).forEach(pg => (pg.blocks || []).forEach(b =>
    (b.paragraphs || []).forEach(p => (p.words || []).forEach(w => {
      const v = ((w.boundingBox || {}).vertices || []).map(q => ({ x: q.x || 0, y: q.y || 0 }));
      if (v.length < 4) return;
      const syms = w.symbols || [];
      const texto = syms.map(s => s.text || '').join('');
      if (!texto) return;
      const ult = (((syms[syms.length - 1] || {}).property || {}).detectedBreak || {}).type || '';
      pal.push({ texto, v, espacio: !!ult });
    }))));
  if (!pal.length) return '';

  // Dirección del texto: promedio de los vectores esquina1→esquina2 de cada palabra de 3+ letras
  let sx = 0, sy = 0;
  pal.forEach(p => {
    if (p.texto.length < 3) return;
    const dx = p.v[1].x - p.v[0].x, dy = p.v[1].y - p.v[0].y, n = Math.hypot(dx, dy) || 1;
    sx += dx / n; sy += dy / n;
  });
  const agrupar = ang => {
    const c = Math.cos(ang), s = Math.sin(ang);
    const rot = q => ({ x: q.x * c + q.y * s, y: -q.x * s + q.y * c });   // gira -ang
    pal.forEach(p => {
      const v = p.v.map(rot);
      p.x0 = Math.min(v[0].x, v[3].x); p.x1 = Math.max(v[1].x, v[2].x); p.cx = (p.x0 + p.x1) / 2;
      p.cy = (v[0].y + v[1].y + v[2].y + v[3].y) / 4;
      const ys = v.map(q => q.y);
      p.h = Math.max(4, Math.min(Math.max(...ys) - Math.min(...ys), ((v[3].y - v[0].y) + (v[2].y - v[1].y)) / 2 || 99999));
    });
    const alturas = pal.map(p => p.h).sort((a, b) => a - b);
    const hMed = alturas[Math.floor(alturas.length / 2)];
    // Se recorren las palabras de izquierda a derecha; cada una va a la línea que, siguiendo su propia
    // inclinación, pasa a su misma altura (así se siguen las filas aunque la hoja esté algo torcida).
    pal.sort((a, b) => a.x0 - b.x0);
    const lineas = [];
    pal.forEach(p => {
      let mejor = null, dist = Infinity;
      lineas.forEach(l => {
        const u = l[l.length - 1];
        if (u.x1 > p.x0 + hMed) return;                  // se solaparía con la palabra anterior
        const f = l[0];
        const pend = l.length > 1 && u.cx - f.cx > hMed * 4 ? (u.cy - f.cy) / (u.cx - f.cx) : 0;
        const d = Math.abs(u.cy + pend * (p.cx - u.cx) - p.cy);
        if (d < hMed * 0.6 && d < dist) { dist = d; mejor = l; }
      });
      if (mejor) mejor.push(p); else lineas.push([p]);
    });
    return { lineas, hMed };
  };
  // 1.ª pasada con la dirección de las palabras; luego se afina la inclinación buscando el ángulo en que
  // las palabras quedan mejor alineadas en filas (perfil de proyección). Esto corrige fotos algo torcidas
  // aunque el lector entregue cajas rectas (sin inclinación), como OCR.space.
  let ang = Math.atan2(sy, sx);
  {
    const hs = pal.map(p => {
      const ys = p.v.map(q => q.y), xs = p.v.map(q => q.x);
      return Math.min(Math.max(...ys) - Math.min(...ys), Math.max(...xs) - Math.min(...xs));
    }).sort((a, b) => a - b);
    const paso = Math.max(2, hs[Math.floor(hs.length / 2)] / 3);
    const cen = pal.map(p => ({ x: p.v.reduce((a, q) => a + q.x, 0) / 4, y: p.v.reduce((a, q) => a + q.y, 0) / 4 }));
    let mejorA = ang, mejorP = -1;
    for (let g = -6; g <= 6.001; g += 0.25) {
      const a = ang + g * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), cub = {};
      cen.forEach(q => { const k = Math.round((-q.x * s + q.y * c) / paso); cub[k] = (cub[k] || 0) + 1; });
      let p = 0; for (const k in cub) p += cub[k] * cub[k];
      if (p > mejorP + 1e-9 || (Math.abs(p - mejorP) < 1e-9 && Math.abs(g) < Math.abs(mejorA - ang) * 180 / Math.PI)) { mejorP = p; mejorA = a; }
    }
    ang = mejorA;
  }
  let { lineas, hMed } = agrupar(ang);
  const pends = lineas.filter(l => l.length >= 4).map(l => {
    const f = l[0], u = l[l.length - 1];
    return u.cx - f.cx > hMed * 10 ? (u.cy - f.cy) / (u.cx - f.cx) : null;
  }).filter(x => x != null).sort((a, b) => a - b);
  if (pends.length >= 3) {
    const m = pends[Math.floor(pends.length / 2)];
    if (Math.abs(m) > 0.005) ({ lineas, hMed } = agrupar(ang + Math.atan(m)));
  }
  lineas.forEach(l => { l.cy = l.reduce((a, p) => a + p.cy, 0) / l.length; });
  lineas.sort((a, b) => a.cy - b.cy);

  // Filas partidas: cuando la hoja está curva o el sello tapa la fila, los números de la derecha
  // (Rcb, Dif, LPNs, "P146REC01") pueden quedar en una línea aparte, sin código de barras. Se juntan con
  // la fila vecina que tiene código y le faltan números, y se vuelven a ordenar de izquierda a derecha.
  const esNum = t => /^-?\d+[.,]\d{2}/.test(t);
  const tieneEan = l => l.some(p => /\d{12,13}/.test(p.texto));
  const soloNumeros = l => l.every(p => esNum(p.texto) || /^\d{1,3}$/.test(p.texto) || /^P\d{2,3}RE/i.test(p.texto) || /^[-.•*,]+$/.test(p.texto))
    && l.some(p => esNum(p.texto));
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    if (!l.length || tieneEan(l) || !soloNumeros(l)) continue;
    const cand = [lineas[i - 1], lineas[i + 1]].filter(v => v && v.length && tieneEan(v) &&
      v.filter(p => esNum(p.texto)).length < 3 && Math.abs(v.cy - l.cy) < hMed * 2.5);
    if (!cand.length) continue;
    const destino = cand.sort((a, b) => Math.abs(a.cy - l.cy) - Math.abs(b.cy - l.cy))[0];
    destino.push(...l); destino.sort((a, b) => a.x0 - b.x0);
    l.length = 0;
  }
  for (let i = lineas.length - 1; i >= 0; i--) if (!lineas[i].length) lineas.splice(i, 1);
  return lineas.map(l => l.map((p, i) => p.texto +
    (i < l.length - 1 && (p.espacio || l[i + 1].x0 - p.x1 > hMed * 0.25) ? ' ' : '')).join('').trim()).join('\n');
}

/**
 * Lee la foto con Google Cloud Vision (DOCUMENT_TEXT_DETECTION). Devuelve { filas, texto }:
 * filas = la hoja armada fila por fila según la posición de las palabras; texto = el orden propio de Vision.
 * Respeta un tope diario (VISION_MAX_DIA, 60 por defecto) para no salir nunca de la capa gratuita sin querer.
 */
function ocrVision_(base64, props) {
  const key = props.getProperty('VISION_API_KEY');
  const tope = Number(props.getProperty('VISION_MAX_DIA')) || 60;
  const hoy = Utilities.formatDate(new Date(), 'America/Lima', 'yyyy-MM-dd');
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const uso = String(props.getProperty('VISION_USO') || '').split('|');
    const n = uso[0] === hoy ? Number(uso[1]) || 0 : 0;
    if (n >= tope) throw new Error('se llegó al tope de ' + tope + ' fotos de hoy (VISION_MAX_DIA).');
    props.setProperty('VISION_USO', hoy + '|' + (n + 1));
  } finally { lock.releaseLock(); }

  const resp = UrlFetchApp.fetch('https://vision.googleapis.com/v1/images:annotate?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ requests: [{
      image: { content: base64 },
      features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
      imageContext: { languageHints: ['es'] }
    }] })
  });
  const codigo = resp.getResponseCode();
  const cuerpo = resp.getContentText();
  if (codigo !== 200) {
    console.warn('Vision respondió ' + codigo + ': ' + cuerpo.slice(0, 300));
    if (codigo === 403 && /billing/i.test(cuerpo)) throw new Error('falta activar la facturación del proyecto de Google Cloud.');
    if (codigo === 403 && /not been used|disabled/i.test(cuerpo)) throw new Error('falta habilitar Cloud Vision API en el proyecto.');
    if (codigo === 400 && /API key/i.test(cuerpo)) throw new Error('la clave VISION_API_KEY no es válida.');
    if (codigo === 429) throw new Error('se alcanzó el límite de consultas de Vision.');
    throw new Error('no respondió bien (' + codigo + ').');
  }
  const json = JSON.parse(cuerpo);
  const r = (json.responses || [])[0] || {};
  if (r.error) throw new Error(r.error.message || 'error al leer la foto.');
  return { filas: limpiarNumerosOcr_(visionAFilas_(json)), texto: (r.fullTextAnnotation || {}).text || '' };
}

/**
 * Lee la foto con OCR.space (plan gratis: clave por correo, sin tarjeta). Pide el "overlay" con la
 * posición de cada palabra y que enderece la foto (detectOrientation), y la convierte al mismo formato
 * de Vision para armar las filas con visionAFilas_. Devuelve { filas, texto }.
 */
function ocrSpace_(base64, mime, props, motor) {
  const key = props.getProperty('OCR_SPACE_API_KEY');
  if (base64.length * 0.75 > 1000000) throw new Error('la foto pesa más de 1 MB (límite del plan gratis).');
  const resp = UrlFetchApp.fetch('https://api.ocr.space/parse/image', {
    method: 'post', muteHttpExceptions: true,
    headers: { apikey: key },
    payload: {
      base64Image: 'data:' + (mime || 'image/jpeg') + ';base64,' + base64,
      OCREngine: String(motor || 2), isOverlayRequired: 'true', detectOrientation: 'true', scale: 'true', isTable: 'true'
    }
  });
  const codigo = resp.getResponseCode();
  const cuerpo = resp.getContentText();
  if (codigo === 403 || /invalid api ?key/i.test(cuerpo)) throw new Error('la clave OCR_SPACE_API_KEY no es válida.');
  if (codigo === 429 || /rate limit|maximum.*requests/i.test(cuerpo)) throw new Error('se alcanzó el límite gratis de consultas de hoy.');
  if (codigo !== 200) { console.warn('OCR.space respondió ' + codigo + ': ' + cuerpo.slice(0, 300)); throw new Error('no respondió bien (' + codigo + ').'); }
  let j;
  try { j = JSON.parse(cuerpo); } catch (e) { throw new Error('respuesta no válida.'); }
  if (j.IsErroredOnProcessing) {
    const m = [].concat(j.ErrorMessage || []).join(' ') || j.ErrorDetails || 'error al leer la foto';
    throw new Error(String(m).slice(0, 200));
  }
  const r = (j.ParsedResults || [])[0] || {};
  const cajas = [];
  (((r.TextOverlay || {}).Lines) || []).forEach(l => (l.Words || []).forEach(w => {
    if (!w.WordText) return;
    const x = Number(w.Left) || 0, y = Number(w.Top) || 0;
    cajas.push({ t: String(w.WordText), x0: x, y0: y, x1: x + (Number(w.Width) || 0), y1: y + (Number(w.Height) || 0) });
  }));
  // OCR.space entrega cajas rectas y a veces NO endereza la foto (texto de costado). Si las palabras
  // largas son más altas que anchas, el texto corre en vertical: se prueban los dos sentidos de lectura
  // y se queda el que arma más filas que cuadran.
  const largas = cajas.filter(c => c.t.length >= 5);
  const vertical = largas.filter(c => (c.y1 - c.y0) > (c.x1 - c.x0)).length > largas.length / 2;
  const armar = modo => {
    const words = cajas.map(c => {
      const v = modo === 'abajo'   ? [[c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1], [c.x0, c.y0]]    // se lee hacia abajo
              : modo === 'arriba'  ? [[c.x0, c.y1], [c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1]]    // se lee hacia arriba
              :                      [[c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1]];
      return { boundingBox: { vertices: v.map(p => ({ x: p[0], y: p[1] })) },
               symbols: [{ text: c.t, property: { detectedBreak: { type: 'SPACE' } } }] };
    });
    return limpiarNumerosOcr_(visionAFilas_({ responses: [{ fullTextAnnotation: { pages: [{ blocks: [{ paragraphs: [{ words }] }] }] } }] }));
  };
  let filas = '';
  if (cajas.length) {
    const modos = vertical ? ['abajo', 'arriba'] : ['normal'];
    filas = modos.map(armar).map(t => {
      const d = parsearOcrConformidad_(t); return { t, n: d.lineas.length, q: d.lineas.length ? calidadOcr_(d) : 0 };
    }).sort((a, b) => b.q - a.q || b.n - a.n)[0].t;
  }
  return { filas, texto: limpiarNumerosOcr_(String(r.ParsedText || '').replace(/\t/g, ' ')) };
}

/**
 * Arregla errores típicos del OCR en los números de la tabla, sin inventar cifras:
 * "- 1.00" -> "-1.00", "1.0C" -> "1.00", "16.00€" -> "16.00", "12.00." -> "12.00",
 * y quita marcas sueltas (".", "•", "/", "'") que deja el visto bueno a lapicero.
 */
function limpiarNumerosOcr_(t) {
  return String(t || '').split('\n').map(l => {
    l = l
      .replace(/(^|\s)-\s+(\d+[.,]\d{2}\b)/g, '$1-$2')
      .replace(/(^|\s)[Oo]([.,]\d{2})(?=\s|$)/g, '$10$2')            // "O.00" / "o.00" -> "0.00"
      .replace(/\b(\d+[.,]\d)[CcOoDQ]\b/g, '$10')
      .replace(/\b(\d+[.,])[Oo]{2}\b/g, '$100')                       // "1.OO" -> "1.00"
      .replace(/(\d[.,]\d{2})[€$%°'´`.,]+(?=\s|$)/g, '$1')
      .replace(/(^|\s)[.•·\/'´`,;:|*。／～~]+(?=\s|$)/g, '$1');
    // En una fila con código de barras, después del primer número con decimales (Un Env) los números
    // enteros que terminan en "00" son decimales sin punto: "000" -> "0.00", "100" -> "1.00", "1200" -> "12.00".
    // (antes de Un Env no se toca: ahí están los "300 ML" de la descripción)
    if (/\d{12,13}/.test(l)) {
      const tk = l.split(/\s+/); let visto = false;
      for (let i = 0; i < tk.length; i++) {
        if (/^-?\d+[.,]\d{2}$/.test(tk[i])) { visto = true; continue; }
        if (visto && /^-?\d{1,4}00$/.test(tk[i]) && tk[i].replace('-', '').length >= 3) tk[i] = tk[i].replace(/(\d{2})$/, '.$1').replace(/^(-?)\./, '$10.');
      }
      l = tk.join(' ');
    }
    return l.replace(/\s{2,}/g, ' ').trim();
  }).join('\n');
}

function ocrDrive_(base64, mime) {
  const token = ScriptApp.getOAuthToken();
  const limite = 'rc' + Date.now();
  const meta = { name: 'ocr-conformidad-temporal', mimeType: 'application/vnd.google-apps.document' };
  const cuerpo = Utilities.newBlob(
      '--' + limite + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
      '\r\n--' + limite + '\r\nContent-Type: ' + mime + '\r\n\r\n').getBytes()
    .concat(Utilities.base64Decode(base64))
    .concat(Utilities.newBlob('\r\n--' + limite + '--').getBytes());
  const sube = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=es&fields=id', {
      method: 'post', contentType: 'multipart/related; boundary=' + limite, payload: cuerpo,
      headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
    });
  if (sube.getResponseCode() !== 200) {
    throw new Error('OCR de Drive no disponible (' + sube.getResponseCode() + '): ' + sube.getContentText().slice(0, 200));
  }
  const id = JSON.parse(sube.getContentText()).id;
  try {
    const txt = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '/export?mimeType=text/plain', {
      headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
    });
    if (txt.getResponseCode() !== 200) throw new Error('OCR de Drive: no se pudo leer el texto (' + txt.getResponseCode() + ').');
    return txt.getContentText('UTF-8');
  } finally {
    UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id, {
      method: 'delete', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
    });
  }
}

/* ---------- Lector de texto OCR (sin IA) ---------- */

/**
 * Convierte el texto del OCR de una conformidad SPSA en { total_rcb, total_env, lineas[] },
 * igual que la respuesta de la IA. El OCR puede devolver la tabla por filas, por columnas
 * o agrupando varias filas (primero los códigos, luego las cantidades); también puede perder
 * signos, puntos decimales o pegar el LPNs a la cantidad. Se prueban las formas posibles de
 * emparejar códigos y cantidades y se queda la que más filas cuadran (Rcb − Env = Dif).
 */
function parsearOcrConformidad_(texto) {
  texto = String(texto || '').replace(/\\/g, '');
  const lineas = texto.split(/\r?\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const reEanG = /(?:^|[^\d])(\d{12,13})(?!\d)/g;
  const reNum = /-?\d+[.,]\d{2}/g;                       // "60.001" (LPNs pegado) -> "60.00"
  const esNumLinea = l => /^-?\d+[.,]\d{2}\d?-?$/.test(l);
  const num = s => Number(String(s).replace(',', '.'));
  // Marca de fin de fila "P146REC01"; el OCR a veces la corta ("P146RE", "P146R") o cambia 6 por 8.
  const esMarca = l => /^P1\w{2}R(E\w*)?$/i.test(l);
  const cuadra = t => t[0] != null && t[1] != null && t[2] != null && Math.abs(Math.abs(t[1] - t[0]) - Math.abs(t[2])) < 0.001;
  // De una lista de números, el primer trío seguido Env, Rcb, Dif que cuadra; si ninguno, los 3 primeros.
  const trio = arr => {
    for (let j = 0; j + 2 < arr.length; j++) if (cuadra([arr[j], arr[j + 1], arr[j + 2]])) return [arr[j], arr[j + 1], arr[j + 2]];
    return [arr[0], arr[1], arr[2]];
  };

  // OC: el número de 8 dígitos que empieza con 1 y más se repite
  const cuentaOc = {};
  (texto.match(/(?:^|\D)(1\d{7})(?!\d)/g) || []).forEach(m => { const o = m.replace(/\D/g, ''); cuentaOc[o] = (cuentaOc[o] || 0) + 1; });
  const oc = Object.keys(cuentaOc).sort((a, b) => cuentaOc[b] - cuentaOc[a])[0] || '';

  // ---- Fila "Total:" ----
  let totalEnv = null, totalRcb = null;
  // "Total:" puede venir solo en su línea o pegado a otro texto ("Observaciones Total:"), o mal leído ("Tota1")
  let idxTotal = lineas.findIndex(l => /^tota[l1I]\b/i.test(l));
  if (idxTotal < 0) idxTotal = lineas.findIndex(l => /\btota[l1I]\s*:/i.test(l));
  const lineasTotal = new Set();
  if (idxTotal >= 0) {
    // a0) los números de las líneas pegadas antes de "Total:" (Env, Rcb, Dif), aunque traigan el LPNs
    //     al lado ("-24.00 2") o un solo decimal ("-1320.0"); solo se aceptan si cuadran.
    const cerca = [];
    for (let j = idxTotal - 1; j >= 0 && j >= idxTotal - 7 && [].concat(...cerca.map(c => c.v)).length < 3; j--) {
      const l = lineas[j];
      if (/^\d{1,3}$/.test(l)) continue;                       // LPNs suelto
      const toks = l.match(/^-?\d+[.,]\d{1,2}(?:\d|-)?(?:\s+-?\d+[.,]\d{1,2}(?:\d|-)?)*(?:\s+\d{1,3})?$/) ? l.match(/-?\d+[.,]\d{1,2}/g) : null;
      if (!toks) break;
      cerca.unshift({ j, v: toks.map(num) });
    }
    const vals = [].concat(...cerca.map(c => c.v));
    if (vals.length >= 3) {
      // El OCR a veces cambia el orden ("-1320.0", "3388.00", "2068.00"): se busca el orden en que
      // Rcb − Env = Dif exacto (con signo) y Env ≥ Rcb.
      const [x, y, z] = vals.slice(-3);
      const ordenes = [[x, y, z], [y, z, x], [z, x, y], [x, z, y], [y, x, z], [z, y, x]];
      const t = ordenes.find(o => Math.abs((o[1] - o[0]) - o[2]) < 0.001 && o[0] >= o[1]);
      if (t) { totalEnv = t[0]; totalRcb = t[1]; cerca.forEach(c => lineasTotal.add(c.j)); }
    }
  }
  if (idxTotal >= 0 && totalEnv == null) {
    // a) cada total en su línea, justo antes de "Total:" (Env, Rcb, Dif y LPNs)
    const prev = [];
    for (let j = idxTotal - 1; j >= 0 && prev.length < 4; j--) {
      if (esNumLinea(lineas[j])) prev.unshift(j);
      else if (/^\d{1,3}$/.test(lineas[j])) continue;
      else break;
    }
    if (prev.length >= 3) {
      const ult = prev.slice(-3);
      totalEnv = num(lineas[ult[0]].match(reNum)[0]);
      totalRcb = num(lineas[ult[1]].match(reNum)[0]);
      ult.forEach(j => lineasTotal.add(j));
    } else {
      // b) en la misma línea o la de al lado; a veces sin punto ("100" = 1.00)
      for (const j of [idxTotal, idxTotal + 1, idxTotal - 1]) {
        const l = lineas[j]; if (!l) continue;
        const toks = (l.replace(/^.*tota[l1I]\s*:?/i, '').match(/-?\d+(?:[.,]\d{2})?/g) || [])
          .map(t => /[.,]/.test(t) ? num(t) : (t.length >= 3 && /00$/.test(t) ? Number(t) / 100 : null));
        if (toks.length >= 2 && toks[0] != null && toks[1] != null) { totalEnv = toks[0]; totalRcb = toks[1]; lineasTotal.add(j); break; }
      }
    }
    if (totalEnv == null) {
      // c) cada total en su línea, DESPUÉS de "Total:" (puede haber texto o el LPNs en medio)
      const sig = [];
      for (let j = idxTotal + 1; j < lineas.length && j <= idxTotal + 8 && sig.length < 3; j++) {
        if (esNumLinea(lineas[j])) sig.push(j);
        else if (sig.length && !/^\d{1,3}$/.test(lineas[j])) break;
      }
      if (sig.length >= 2) {
        totalEnv = num(lineas[sig[0]].match(reNum)[0]);
        totalRcb = num(lineas[sig[1]].match(reNum)[0]);
        sig.forEach(j => lineasTotal.add(j));
      }
    }
    if (totalEnv == null) {
      // c2) después de "Total:" con varios números en una misma línea ("1571.00" / "1415.00 -156.00 2"):
      //     se juntan los números de las líneas que solo tienen números y se toma Env, Rcb, Dif si cuadran
      const vals = [], usadas = [];
      for (let j = idxTotal + 1; j < lineas.length && j <= idxTotal + 4 && vals.length < 3; j++) {
        const l = lineas[j];
        if (!/^[\s\d.,-]+$/.test(l)) { if (vals.length) break; else continue; }
        const toks = l.match(/-?\d+[.,]\d{1,2}/g) || [];
        if (!toks.length) continue;                 // LPNs suelto
        toks.forEach(t => vals.push(num(t))); usadas.push(j);
      }
      if (vals.length >= 3 && cuadra(vals.slice(0, 3)) || vals.length === 2) {
        totalEnv = vals[0]; totalRcb = vals[1];
        usadas.forEach(j => lineasTotal.add(j));
      }
    }
    if (totalEnv == null) {
      // d) "Total" quedó lejos de sus números (el OCR lee la columna izquierda primero):
      //    los totales son los números que vienen justo después de la última marca "P146REC01"
      let ultMarca = -1;
      lineas.forEach((l, i) => { if (esMarca(l)) ultMarca = i; });
      if (ultMarca >= 0) {
        const sig = [];
        for (let j = ultMarca + 1; j < lineas.length && j <= ultMarca + 8 && sig.length < 3; j++) {
          if (esNumLinea(lineas[j])) sig.push(j);
          else if (/^\d{1,3}$/.test(lineas[j]) || /^tota[l1I]\b/i.test(lineas[j])) continue;
          else break;
        }
        if (sig.length >= 2) {
          const v = sig.map(j => num(lineas[j].match(reNum)[0]));
          // si viene la diferencia, debe cuadrar: |Rcb - Env| = |Dif|
          if (v.length < 3 || Math.abs(Math.abs(v[1] - v[0]) - Math.abs(v[2])) < 0.001) {
            totalEnv = v[0]; totalRcb = v[1];
            sig.forEach(j => lineasTotal.add(j));
          }
        }
      }
    }
  }

  // ---- Códigos de barras y cantidades, en orden de aparición ----
  const eans = [];          // { ean, i (línea), desc }
  const nums = [];          // { v, i }
  const marcas = [];        // líneas "P146REC01" (fin de cada fila)
  lineas.forEach((l, i) => {
    if (/nro proveed|ruc/i.test(l)) return;
    let m; reEanG.lastIndex = 0;
    const enLinea = [];
    while ((m = reEanG.exec(l))) enLinea.push(m[1]);
    enLinea.forEach(e => eans.push({ ean: e, i, desc: '' }));
    if (enLinea.length === 1) {   // descripción en la misma línea o en la siguiente
      const resto = l.slice(l.indexOf(enLinea[0]) + enLinea[0].length).split(reNum)[0].trim();
      if (/[A-Za-z]{3}/.test(resto)) eans[eans.length - 1].desc = resto;
    }
    if (esMarca(l)) marcas.push(i);
    if (!lineasTotal.has(i) && !/\d{4}-\d{2}-\d{2}/.test(l)) {
      (l.match(reNum) || []).forEach(t => nums.push({ v: num(t), i }));
    }
  });
  const N = eans.length;
  if (!N) return { pagina: null, total_env: totalEnv, total_rcb: totalRcb, lineas: [] };
  // descripción en la línea siguiente (solo si es de un único producto)
  eans.forEach((e, k) => {
    if (e.desc) return;
    const sig = lineas[e.i + 1] || '';
    // Si hay otros códigos pegados (antes o después), Drive juntó varias descripciones en una línea:
    // no se puede saber cuál es de cuál, así que se deja vacía (la app usa la de la hoja Productos).
    const otroCerca = (k + 1 < N && eans[k + 1].i <= e.i + 3) || (k > 0 && eans[k - 1].i >= e.i - 3);
    if (!otroCerca && /[A-Za-z]{3}/.test(sig) && !esNumLinea(sig) && !/^ASN|descrip|nro |cod barra/i.test(sig)) e.desc = sig;
  });

  // ---- Formas de emparejar ----
  const candidatos = [];
  const v = nums.map(n => n.v);
  // A) por filas: de 3 en 3 en el orden de aparición (Env, Rcb, Dif)
  if (v.length >= 3 * N) candidatos.push(eans.map((e, k) => [v[3 * k], v[3 * k + 1], v[3 * k + 2]]));
  // B) por columnas: N de Env, luego N de Rcb, luego N de Dif
  if (v.length >= 3 * N) candidatos.push(eans.map((e, k) => [v[k], v[N + k], v[2 * N + k]]));
  // C) por grupos que terminan en "P146REC01": tolera números perdidos en una fila
  if (marcas.length >= N) {
    const grupos = []; let desde = -1;
    marcas.forEach(mk => { grupos.push(nums.filter(n => n.i > desde && n.i < mk).map(n => n.v)); desde = mk; });
    const utiles = grupos.filter(g => g.length);
    if (utiles.length === N) candidatos.push(eans.map((e, k) => trio(utiles[k])));
  }
  // D) cada código con los números de su propia línea o las siguientes (tabla por filas clásica)
  candidatos.push(eans.map((e, k) => {
    const hasta = k + 1 < N ? eans[k + 1].i : (idxTotal >= 0 ? idxTotal : lineas.length);
    const propios = nums.filter(n => n.i >= e.i && n.i < Math.max(hasta, e.i + 1)).map(n => n.v);
    return trio(propios);
  }));

  let mejor = candidatos[0], puntos = -1;
  candidatos.forEach(c => { const p = c.filter(cuadra).length; if (p > puntos) { puntos = p; mejor = c; } });

  // e) "Total" está en la hoja pero sus números no se ubicaron: si la suma de Env y Rcb de las filas
  //    aparece en el texto MÁS veces de las que usan las propias filas, esos números son la fila Total.
  if (totalRcb == null && /\btota[l1I]\b/i.test(texto)) {
    const ok = mejor.every(cuadra);
    if (ok) {
      const sEnv = mejor.reduce((a, t) => a + t[0], 0), sRcb = mejor.reduce((a, t) => a + t[1], 0);
      const veces = x => v.filter(y => Math.abs(y - x) < 0.001).length;
      const enFilas = x => mejor.reduce((a, t) => a + [t[0], t[1], t[2]].filter(y => Math.abs(y - x) < 0.001).length, 0);
      if (veces(sRcb) > enFilas(sRcb) && veces(sEnv) > enFilas(sEnv)) { totalEnv = sEnv; totalRcb = sRcb; }
    }
  }

  // El OCR suele perder el signo menos: si |Rcb − Env| = |Dif|, el Dif correcto es Rcb − Env.
  return {
    pagina: null, total_env: totalEnv, total_rcb: totalRcb,
    lineas: eans.map((e, k) => {
      const [env, rcb, difLeida] = mejor[k];
      const dif = cuadra(mejor[k]) ? rcb - env : (difLeida == null ? null : difLeida);
      return { oc, ean: e.ean, descripcion: e.desc, un_env: env == null ? null : env, un_rcb: rcb == null ? null : rcb, dif };
    })
  };
}

/** Qué tan confiable salió: proporción de filas donde Rcb − Env = Dif. */
function calidadOcr_(datos) {
  const l = datos.lineas || [];
  if (!l.length) return 0;
  return l.filter(x => x.un_env != null && x.un_rcb != null && x.dif != null &&
    Math.abs((x.un_rcb - x.un_env) - x.dif) < 0.001).length / l.length;
}


/**
 * Convierte el texto de la IA en { lineas: [...] }. Si el JSON viene roto o sin filas,
 * lanza error para que leerConIA_ pruebe con la siguiente IA (antes la foto quedaba "vacía").
 */
function respuestaIA_(texto) {
  let datos;
  try { datos = JSON.parse(extraerJson_(texto)); }
  catch (e) { throw new Error('devolvió una respuesta que no es JSON válido.'); }
  if (Array.isArray(datos)) datos = { lineas: datos };
  if (!datos || !Array.isArray(datos.lineas) || !datos.lineas.length) {
    throw new Error('no encontró filas de productos en la foto.');
  }
  return datos;
}

/** Número o null; acepta "15,00" y "15.00". */
function numero_(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).trim().replace(',', '.'));
  return isNaN(n) ? null : n;
}

/** Saca el JSON aunque la IA lo envuelva en ```json ... ``` o agregue texto alrededor. */
function extraerJson_(texto) {
  const t = String(texto || '').replace(/```(?:json)?/gi, '').trim();
  const i = t.indexOf('{'), f = t.lastIndexOf('}');
  return i >= 0 && f > i ? t.slice(i, f + 1) : '{}';
}

/**
 * Llama a Gemini con reintentos. Si el modelo está saturado (503), con límite (429)
 * o con error interno (500), espera y reintenta; luego prueba el modelo de respaldo.
 */
function llamarGemini_(key, modelos, cuerpo) {
  const esperas = [2000, 5000, 10000];   // milisegundos entre reintentos
  let ultimo = '';
  const lista = modelos.filter((m, i) => m && modelos.indexOf(m) === i);
  for (const modelo of lista) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      modelo + ':generateContent';
    for (let intento = 0; intento <= esperas.length; intento++) {
      const resp = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
        payload: JSON.stringify(cuerpo), muteHttpExceptions: true
      });
      const codigo = resp.getResponseCode();
      if (codigo === 200) return JSON.parse(resp.getContentText());
      ultimo = codigo;
      const detalle = resp.getContentText();
      console.warn('Gemini ' + modelo + ' respondió ' + codigo + ': ' + detalle.slice(0, 300));
      // Cuota del día agotada: no sirve reintentar; se marca para saltar Gemini por 1 hora.
      if (codigo === 429 && /per day|PerDay|RESOURCE_EXHAUSTED/i.test(detalle)) {
        CacheService.getScriptCache().put('gemini_agotado', '1', 3600);
        throw new Error('Se acabó la cuota gratuita diaria de Gemini (se reinicia de madrugada).');
      }
      if ([429, 500, 503].indexOf(codigo) < 0) break;   // otro error: no sirve reintentar este modelo
      if (intento < esperas.length) Utilities.sleep(esperas[intento]);
    }
  }
  if (ultimo === 503 || ultimo === 500) {
    throw new Error('Gemini está saturado en este momento. Espera un minuto y pulsa "Procesar fotos" otra vez.');
  }
  if (ultimo === 429) {
    throw new Error('Se alcanzó el límite de consultas del plan gratuito de Gemini. Espera un minuto e intenta de nuevo.');
  }
  throw new Error('Gemini no respondió bien (' + ultimo + '). Intenta de nuevo.');
}

/* ---------- Comparación ---------- */

/** Compara la conformidad leída contra TODAS las guías de una orden de compra. */
function comparar(oc, fecha, leidos, pin) {
  validarPin_(pin);
  if (!oc) throw new Error('Debes elegir una orden de compra.');
  const { porCod, porEan } = mapaProductos_();
  const esperado = {};
  const sinEan = [];
  const guias = [];

  filas_(HOJAS.DOCUMENTOS).forEach(r => {
    if (String(r.ORDEN_COMPRA).trim() !== oc) return;
    if (fecha && fechaTxt_(r.FECHA) !== fecha) return;
    const g = String(r.GUIA || '').trim();
    if (g && guias.indexOf(g) < 0) guias.push(g);
    const cod = normCod_(r.COD_INTERNO);
    const p = porCod[cod];
    if (!p || !p.ean) {
      // Entregado según la guía pero NO registrado en Productos: no se puede cruzar.
      sinEan.push({ cod, desc: String(r.DESCRIPCION || '').trim(), cantidad: Number(r.CANTIDAD) || 0,
        unidad: String(r.UNIDAD || ''), guia: g });
      return;
    }
    const bultos = Number(r.CANTIDAD) || 0;
    const cant = redondear_(bultos * p.factor);
    if (!esperado[p.ean]) esperado[p.ean] = { ean: p.ean, cod, desc: p.desc, esperado: 0,
      bultos: 0, factores: [], unidad: String(r.UNIDAD || '') };
    const e = esperado[p.ean];
    e.esperado = redondear_(e.esperado + cant);
    e.bultos += bultos;
    if (e.factores.indexOf(p.factor) < 0) e.factores.push(p.factor);
  });
  if (!guias.length && !Object.keys(esperado).length && !sinEan.length) {
    throw new Error('La orden de compra ' + oc + ' no tiene guías cargadas.');
  }

  const leido = {}, descFoto = {}, enviadoPV = {};
  (leidos || []).forEach(l => {
    const ean = limpiarEan_(l.ean);
    if (!ean) return;
    leido[ean] = redondear_((leido[ean] || 0) + (Number(l.cantidad) || 0));
    if (l.enviado !== null && l.enviado !== undefined && l.enviado !== '')
      enviadoPV[ean] = (enviadoPV[ean] || 0) + Number(l.enviado);
    if (l.descripcion && !descFoto[ean]) descFoto[ean] = String(l.descripcion);
  });

  const filas = [];
  Object.values(esperado).forEach(e => {
    const r = leido[e.ean];
    let estado;
    if (r === undefined) estado = 'NO_INGRESADO';
    else if (Math.abs(r - e.esperado) < 0.001) estado = 'OK';
    else if (r < e.esperado) estado = 'FALTA';
    else estado = 'SOBRA';
    filas.push({ ean: e.ean, cod: e.cod, desc: e.desc, esperado: e.esperado,
      leido: r === undefined ? 0 : r, diferencia: redondear_((r || 0) - e.esperado), estado,
      enviadoPV: enviadoPV[e.ean] === undefined ? null : enviadoPV[e.ean],
      // Detalle de la guía: bultos despachados y factor (si hay un solo factor)
      bultos: e.bultos, factor: e.factores.length === 1 ? e.factores[0] : null, unidadGuia: e.unidad });
  });
  Object.keys(leido).forEach(ean => {
    if (esperado[ean]) return;
    // Pedido por la tienda (Un Env) pero no despachado ni recibido (Un Rcb 0): no es observación.
    if (!leido[ean]) return;
    const p = porEan[ean];
    filas.push({ ean, cod: p ? p.cod : '', desc: p ? p.desc : (descFoto[ean] || 'Producto sin registrar') + ' (código de barras no registrado en Productos)',
      esperado: 0, leido: leido[ean], diferencia: leido[ean], estado: 'NO_FACTURADO',
      enviadoPV: enviadoPV[ean] === undefined ? null : enviadoPV[ean] });
  });

  const orden = { NO_INGRESADO: 0, FALTA: 1, SOBRA: 2, NO_FACTURADO: 3, OK: 4 };
  filas.sort((a, b) => orden[a.estado] - orden[b.estado]);

  const resumen = { OK: 0, FALTA: 0, SOBRA: 0, NO_INGRESADO: 0, NO_FACTURADO: 0 };
  filas.forEach(f => resumen[f.estado]++);
  const conforme = filas.length > 0 && resumen.OK === filas.length && sinEan.length === 0;

  // El registro no debe impedir que el transportista vea el resultado. Una celda de Sheets
  // admite 50 000 caracteres: si el detalle es más largo se guardan solo las observaciones.
  let guardado = true;
  try {
    let detalle = JSON.stringify(filas);
    if (detalle.length > 49000) detalle = JSON.stringify(filas.filter(f => f.estado !== 'OK'));
    if (detalle.length > 49000) detalle = detalle.slice(0, 48900) + '…(recortado)';
    ss_().getSheetByName(HOJAS.REVISIONES).appendRow([
      new Date(), oc, guias.join(', '), conforme ? 'CONFORME' : 'CON OBSERVACIONES',
      resumen.OK, resumen.FALTA, resumen.SOBRA, resumen.NO_INGRESADO, resumen.NO_FACTURADO,
      detalle
    ]);
  } catch (e) {
    guardado = false;
    console.error('No se pudo guardar la revisión de la OC ' + oc + ': ' + e.message);
  }

  return { filas, resumen, conforme, sinEan, guias, guardado };
}

/* ---------- Utilidades de código de barras ---------- */

/** Evita ruido de decimales (0.1 * 3 = 0.30000000000000004). */
function redondear_(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function limpiarEan_(v) {
  let s = String(v == null ? '' : v).replace(/\D/g, '');
  if (s.length === 12) s = '0' + s; // UPC-A como EAN-13
  return s;
}

function eanValido_(ean) {
  if (!/^\d+$/.test(ean) || [8, 12, 13].indexOf(ean.length) < 0) return false;
  const d = ean.split('').map(Number);
  const control = d.pop();
  let suma = 0;
  d.reverse().forEach((n, i) => suma += n * (i % 2 === 0 ? 3 : 1));
  return (10 - (suma % 10)) % 10 === control;
}

/* ---------- Prueba rápida de la clave de Gemini ---------- */

/**
 * Ejecutar a mano para probar el OCR de Drive con una foto real:
 * sube una foto de conformidad (JPG o PNG) a la carpeta de los XML y ejecuta esta función.
 * Muestra el texto que devuelve Drive y las filas que se arman.
 */
function probarOcrDrive() {
  soloEditor_();
  const idCarpeta = PropertiesService.getScriptProperties().getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO;
  const it = DriveApp.getFolderById(idCarpeta).getFiles();
  let foto = null;
  while (it.hasNext()) {
    const f = it.next();
    if (/^image\//.test(f.getMimeType()) && (!foto || f.getLastUpdated() > foto.getLastUpdated())) foto = f;
  }
  if (!foto) { Logger.log('❌ No hay ninguna foto (JPG/PNG) en la carpeta de los XML. Sube una y vuelve a ejecutar.'); return; }
  Logger.log('Foto: ' + foto.getName());
  let texto;
  try {
    texto = ocrDrive_(Utilities.base64Encode(foto.getBlob().getBytes()), foto.getMimeType());
  } catch (e) { Logger.log('❌ ' + e.message); return; }
  Logger.log('--- Texto del OCR (inicio) ---\n' + texto.slice(0, 3000));
  const datos = parsearOcrConformidad_(texto);
  Logger.log('--- Resultado ---\nFilas: ' + datos.lineas.length + '   Cuadran: ' + Math.round(calidadOcr_(datos) * 100) +
    ' %   Total Rcb: ' + datos.total_rcb);
  datos.lineas.forEach(l => Logger.log(l.ean + '   Env ' + l.un_env + '   Rcb ' + l.un_rcb + '   Dif ' + l.dif + '   ' + l.descripcion));
  Logger.log(calidadOcr_(datos) >= 0.8 && datos.lineas.length ? '✅ El OCR sirve para esta foto.' : '⚠ El OCR no armó bien esta hoja: mándale este registro a quien te ayuda a ajustarlo.');
}

/**
 * Ejecutar a mano: lee con Cloud Vision la foto más reciente de la carpeta "Lecturas" (o de la carpeta
 * de los XML) y muestra las filas armadas y el resultado. Sirve para comprobar que la clave funciona.
 */
function probarVision() {
  soloEditor_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('VISION_API_KEY')) { Logger.log('❌ Falta VISION_API_KEY en las propiedades del script.'); return; }
  const padre = DriveApp.getFolderById(props.getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO);
  const carpetas = [padre]; const sub = padre.getFoldersByName('Lecturas'); if (sub.hasNext()) carpetas.unshift(sub.next());
  let foto = null;
  for (const c of carpetas) {
    const it = c.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (/^image\//.test(f.getMimeType()) && (!foto || f.getDateCreated() > foto.getDateCreated())) foto = f;
    }
    if (foto) break;
  }
  if (!foto) { Logger.log('❌ No hay ninguna foto en "Lecturas" ni en la carpeta de los XML.'); return; }
  Logger.log('Foto: ' + foto.getName());
  let v;
  try { v = ocrVision_(Utilities.base64Encode(foto.getBlob().getBytes()), props); }
  catch (e) { Logger.log('❌ Vision: ' + e.message); return; }
  Logger.log('--- Filas armadas por Vision (inicio) ---\n' + v.filas.slice(0, 3000));
  const datos = parsearOcrConformidad_(v.filas);
  Logger.log('--- Resultado ---\nFilas: ' + datos.lineas.length + '   Cuadran: ' + Math.round(calidadOcr_(datos) * 100) +
    ' %   Total Env/Rcb: ' + datos.total_env + ' / ' + datos.total_rcb);
  datos.lineas.forEach(l => Logger.log(l.ean + '   Env ' + l.un_env + '   Rcb ' + l.un_rcb + '   Dif ' + l.dif + '   ' + l.descripcion));
  Logger.log(calidadOcr_(datos) >= 0.8 && datos.lineas.length ? '✅ Vision leyó bien esta hoja.' : '⚠ Vision no armó bien esta hoja: manda este registro para ajustarlo.');
}

/**
 * Ejecutar a mano: lee con OCR.space la foto más reciente de "Lecturas" (o de la carpeta de los XML)
 * y muestra las filas armadas. Sirve para comprobar que la clave funciona.
 */
function probarOcrSpace() {
  soloEditor_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('OCR_SPACE_API_KEY')) { Logger.log('❌ Falta OCR_SPACE_API_KEY en las propiedades del script.'); return; }
  const padre = DriveApp.getFolderById(props.getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO);
  const carpetas = [padre]; const sub = padre.getFoldersByName('Lecturas'); if (sub.hasNext()) carpetas.unshift(sub.next());
  let foto = null;
  for (const c of carpetas) {
    const it = c.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (/^image\//.test(f.getMimeType()) && (!foto || f.getDateCreated() > foto.getDateCreated())) foto = f;
    }
    if (foto) break;
  }
  if (!foto) { Logger.log('❌ No hay ninguna foto en "Lecturas" ni en la carpeta de los XML.'); return; }
  Logger.log('Foto: ' + foto.getName());
  let o;
  try { o = ocrSpace_(Utilities.base64Encode(foto.getBlob().getBytes()), foto.getMimeType(), props); }
  catch (e) { Logger.log('❌ OCR.space: ' + e.message); return; }
  Logger.log('--- Filas armadas (inicio) ---\n' + o.filas.slice(0, 3000));
  const datos = parsearOcrConformidad_(o.filas);
  Logger.log('--- Resultado ---\nFilas: ' + datos.lineas.length + '   Cuadran: ' + Math.round(calidadOcr_(datos) * 100) +
    ' %   Total Env/Rcb: ' + datos.total_env + ' / ' + datos.total_rcb);
  datos.lineas.forEach(l => Logger.log(l.ean + '   Env ' + l.un_env + '   Rcb ' + l.un_rcb + '   Dif ' + l.dif + '   ' + l.descripcion));
  Logger.log(calidadOcr_(datos) >= 0.8 && datos.lineas.length ? '✅ OCR.space leyó bien esta hoja.' : '⚠ OCR.space no armó bien esta hoja: manda este registro para ajustarlo.');
}

/**
 * Ejecutar a mano: compara los motores 1, 2 y 3 de OCR.space con la foto más reciente de "OCR fallidos"
 * (o de "Lecturas") y muestra cuántas filas arma cada uno y cuántas cuadran. Sirve para elegir el motor.
 */
function compararMotoresOcrSpace() {
  soloEditor_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('OCR_SPACE_API_KEY')) { Logger.log('❌ Falta OCR_SPACE_API_KEY.'); return; }
  const padre = DriveApp.getFolderById(props.getProperty('XML_FOLDER_ID') || XML_FOLDER_ID_DEFECTO);
  let foto = null;
  for (const nombre of ['OCR fallidos', 'Lecturas']) {
    const it = padre.getFoldersByName(nombre); if (!it.hasNext()) continue;
    const fs = it.next().getFiles();
    while (fs.hasNext()) { const f = fs.next(); if (/^image\//.test(f.getMimeType()) && (!foto || f.getDateCreated() > foto.getDateCreated())) foto = f; }
    if (foto) break;
  }
  if (!foto) { Logger.log('❌ No hay fotos.'); return; }
  Logger.log('Foto: ' + foto.getName());
  const b64 = Utilities.base64Encode(foto.getBlob().getBytes());
  ['1', '2', '3'].forEach(m => {
    try {
      const o = ocrSpace_(b64, foto.getMimeType(), props, m);
      const d = parsearOcrConformidad_(o.filas);
      Logger.log('Motor ' + m + ': ' + d.lineas.length + ' filas, ' + Math.round((d.lineas.length ? calidadOcr_(d) : 0) * 100) + ' % cuadran.  Rcb: ' +
        d.lineas.map(l => l.un_rcb).join(', '));
    } catch (e) { Logger.log('Motor ' + m + ': ❌ ' + e.message); }
  });
}

/** Ejecutar a mano: confirma que Claude responde con su clave y modelo. */
function probarClaude() {
  soloEditor_();
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('CLAUDE_API_KEY');
  const modelo = props.getProperty('CLAUDE_MODEL') || 'claude-haiku-5-5';
  if (!key) { Logger.log('❌ Falta CLAUDE_API_KEY en las propiedades del script.'); return; }
  const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: modelo, max_tokens: 20, messages: [{ role: 'user', content: 'Responde solo: OK' }] })
  });
  const codigo = resp.getResponseCode();
  if (codigo === 200) {
    const j = JSON.parse(resp.getContentText());
    Logger.log('✅ Claude responde con el modelo ' + modelo + ': ' + (j.content || []).map(b => b.text || '').join('').trim());
  } else {
    Logger.log('❌ Error ' + codigo + ' con el modelo ' + modelo + ':\n' + resp.getContentText().slice(0, 800));
  }
}

/** Ejecutar a mano: confirma que la clave y el modelo de Gemini responden. */
function probarGemini() {
  soloEditor_();
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('GEMINI_API_KEY');
  const modelo = props.getProperty('GEMINI_MODEL') || 'gemini-2.5-flash';
  if (!key) { Logger.log('❌ Falta GEMINI_API_KEY en las propiedades del script.'); return; }
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    modelo + ':generateContent';
  const resp = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({ contents: [{ parts: [{ text: 'Responde solo: OK' }] }] })
  });
  const codigo = resp.getResponseCode();
  if (codigo === 200) {
    const j = JSON.parse(resp.getContentText());
    const texto = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
    Logger.log('✅ Gemini responde con el modelo ' + modelo + ': ' + texto.trim());
  } else {
    Logger.log('❌ Error ' + codigo + ' con el modelo ' + modelo + ':\n' + resp.getContentText().slice(0, 800));
  }
}