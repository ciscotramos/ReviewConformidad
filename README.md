# Review Conformidad

App web para que el transportista de **Ruta Sur S.A.C.** valide en tienda la conformidad de recepción de **Plaza Vea (SPSA) Tacna** contra las guías de remisión de cada orden de compra.

## Cómo funciona

1. Los XML de las guías (SUNAT) se dejan en una carpeta de Google Drive. La app los lee sola: saca la orden de compra, la factura, la fecha de reparto (inicio de traslado) y los productos.
2. El transportista elige la fecha y la **orden de compra**, y toma fotos de las páginas de la conformidad.
3. Se lee cada foto con el **OCR gratuito de Google Drive**; si no logra armar bien la tabla, pasa a **Gemini** y luego a **Claude** (opcional). Se obtiene de cada fila el **Nro OC**, el **Cod Barra**, el **Un Env** (pedido de tienda) y el **Un Rcb** (unidades recibidas).
4. Se comparan las guías × **FACTOR** (unidades por paquete) contra **Un Rcb**, agrupando por código de barras, y se muestra:
   - **Conforme**, **Falta cantidad**, **Ingresó de más**, **No ingresado**.
   - **En la conformidad pero no en las guías**.
   - **Entregado pero no registrado en Productos** (aviso desde que se elige la orden).
   - Avisos de lectura: OC de la hoja distinta de la elegida, suma distinta de la fila *Total:*, cantidades que no cuadran con *Rep Dif* y códigos repetidos.
5. Cada revisión queda guardada en la hoja **Revisiones**, y el reporte se puede copiar para WhatsApp.

## Estructura

| Archivo | Para qué sirve |
|---|---|
| `apps-script/Code.gs` | Servidor (Google Apps Script): lectura de XML, IA, comparación, PIN |
| `apps-script/Index.html` | Pantalla de la app (móvil) |
| `index.html` | Página de GitHub Pages que muestra la app a pantalla completa, sin el aviso de Google |
| `favicon.svg`, `*.png` | Íconos (`icono-512.png` para la APK) |

## Instalación en Apps Script

1. Crea un proyecto en script.google.com y pega `Code.gs` e `Index.html` (el nombre `Index` va con mayúscula).
2. En **Configuración del proyecto → Propiedades del script**:
   - `IA_ORDEN` (opcional): orden de lectura, por defecto `drive,gemini,claude`.
   - `VISION_API_KEY` (recomendado): clave de Google Cloud Vision. Si está, Vision lee primero y arma las filas por la posición de cada palabra.
   - `VISION_MAX_DIA` (opcional): tope de fotos por día para Vision (60 por defecto).
   - `CLAUDE_API_KEY` (opcional, de pago): clave de la API de Claude (platform.claude.com).
   - `CLAUDE_MODEL` (opcional): por defecto `claude-haiku-5-5`; más preciso: `claude-sonnet-5-5`.
   - `GEMINI_API_KEY`: clave de Google AI Studio. Respaldo si el OCR no logra leer la hoja.
   - `GEMINI_MODEL`: por ejemplo `gemini-4-hydrogen`.
   - `APP_PIN`: PIN del transportista (si está vacío, la app no pide PIN).
   - `XML_FOLDER_ID` (opcional): ID de la carpeta de Drive con los XML.
   - `SHEET_ID`: se crea solo la primera vez.
3. Ejecuta `setup`, luego `instalarLecturaAutomatica` (revisa la carpeta cada 30 minutos) y `probarClaude` / `probarGemini`.
4. **Implementar → Nueva implementación → Aplicación web**: ejecutar como *Yo*, acceso *Cualquier usuario*.
5. Copia la URL `/exec` y ponla en `index.html` (en lugar de `URL_DE_LA_APP_WEB`).

## Hojas del Sheet

- **Productos**: `COD_INTERNO | EAN | DESCRIPCION | FACTOR`. Se pueden agregar productos en cualquier momento.
- **Documentos**: líneas de las guías leídas de los XML.
- **Revisiones**: historial de cada validación.
- **XML_Procesados**: control de los XML leídos.

## Pruebas automáticas

La lógica de `Code.gs` (lectura de guías XML, lector de OCR, códigos de barras, comparación, PIN) se prueba en la PC sin tocar Google:

```bash
node --test tests/code.test.js
```

Solo necesita Node 18 o superior. Conviene correrlas antes de pegar un `Code.gs` nuevo en Apps Script.

## GitHub Pages

Settings → Pages → *Deploy from a branch* → `main` / `(root)`. El enlace de Pages se usa como URL de la APK.
