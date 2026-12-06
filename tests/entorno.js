/**
 * Simula lo mínimo de Google Apps Script (Sheets, propiedades, caché, etc.) para poder
 * probar la lógica de apps-script/Code.gs en la PC con Node, sin tocar Google.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function hojaFalsa(nombre, datos) {
  const sh = {
    nombre, datos,
    getName: () => nombre,
    getLastRow: () => datos.length,
    getLastColumn: () => (datos[0] || []).length,
    getDataRange: () => ({ getValues: () => datos.map(f => f.slice()) }),
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => datos.slice(r - 1, r - 1 + nr).map(f => {
        const fila = [];
        for (let j = 0; j < nc; j++) fila.push(f[c - 1 + j] === undefined ? '' : f[c - 1 + j]);
        return fila;
      }),
      setValues: v => {
        v.forEach((fila, i) => {
          while (datos.length < r + i) datos.push([]);
          fila.forEach((x, j) => {
            // Igual que Sheets: un texto que empieza con ' se guarda como texto sin el apóstrofo
            datos[r - 1 + i][c - 1 + j] = typeof x === 'string' && x.startsWith("'") ? x.slice(1) : x;
          });
        });
        return sh.getRange(r, c, nr, nc);
      },
      setNumberFormat: () => sh.getRange(r, c, nr, nc),
      setFontWeight: () => sh.getRange(r, c, nr, nc)
    }),
    appendRow: fila => {
      // Límite real de Google Sheets: una celda admite hasta 50 000 caracteres
      if (fila.some(x => typeof x === 'string' && x.length > 50000)) {
        throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.');
      }
      datos.push(fila.slice()); return sh;
    },
    deleteRow: i => { datos.splice(i - 1, 1); },
    setFrozenRows: () => {}
  };
  return sh;
}

function crearEntorno({ hojas = {}, props = {}, usuarioActivo = 'dueno@gmail.com', fetch } = {}) {
  const sheets = {};
  Object.keys(hojas).forEach(n => { sheets[n] = hojaFalsa(n, hojas[n]); });
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = hojaFalsa(n, [])),
    getUrl: () => 'https://docs.google.com/fake'
  };
  const cache = {};
  const avisos = [];
  const ctx = {
    console: { log() {}, warn: m => avisos.push(String(m)), error: m => avisos.push(String(m)) },
    Logger: { log() {} },
    JSON, Math, Date, Number, String, Array, Object, RegExp, Set, Error, isNaN, encodeURIComponent,
    SpreadsheetApp: { getActive: () => ss, openById: () => ss, create: () => ss },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = v; }
    }) },
    CacheService: { getScriptCache: () => ({
      get: k => (k in cache ? cache[k] : null),
      put: (k, v) => { cache[k] = v; },
      remove: k => { delete cache[k]; }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Session: {
      getActiveUser: () => ({ getEmail: () => usuarioActivo }),
      getEffectiveUser: () => ({ getEmail: () => 'dueno@gmail.com' })
    },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        const l = new Date(d.getTime() - 5 * 3600e3); // Lima UTC-5
        return fmt.replace('yyyy', l.getUTCFullYear()).replace('MM', String(l.getUTCMonth() + 1).padStart(2, '0'))
          .replace('dd', String(l.getUTCDate()).padStart(2, '0'));
      },
      sleep() {}
    },
    UrlFetchApp: { fetch: fetch || (() => { throw new Error('sin red en pruebas'); }) },
    HtmlService: {}, ScriptApp: {}, DriveApp: {}
  };
  vm.createContext(ctx);
  const codigo = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(codigo, ctx, { filename: 'Code.gs' });
  ctx.__hojas = sheets;
  ctx.__avisos = avisos;
  ctx.__props = props;
  return ctx;
}

module.exports = { crearEntorno };
