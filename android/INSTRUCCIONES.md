# APK de Review Conformidad: pasos en Android Studio

## 1. Crear el proyecto
1. **File → New → New Project → Empty Views Activity** (no "Empty Activity", que es la de Compose).
2. Llénalo así:
   - **Name:** `Review Conformidad`
   - **Package name:** `pe.rutasur.conformidad`
   - **Language:** `Kotlin`
   - **Minimum SDK:** `API 29 (Android 10)`
3. Pulsa **Finish** y espera a que termine de sincronizar (Gradle).

## 2. Reemplazar 3 archivos
| Archivo de este ZIP | Dónde va en tu proyecto |
|---|---|
| `app/src/main/java/pe/rutasur/conformidad/MainActivity.kt` | reemplaza el `MainActivity.kt` que creó Android Studio |
| `app/src/main/AndroidManifest.xml` | reemplaza `app/src/main/AndroidManifest.xml` |
| `app/src/main/res/xml/file_paths.xml` | **nuevo**: cópialo dentro de `res/xml/` (junto a `backup_rules.xml`) |

> Si en el Manifest sale en rojo `@style/Theme.ReviewConformidad`, abre `res/values/themes.xml`,
> mira cómo se llama tu tema (`<style name="Theme.XXXX" ...>`) y pon ese mismo nombre en el Manifest.

Si Android Studio creó también `res/layout/activity_main.xml`, puedes dejarlo: el código nuevo no lo usa.

## 3. Ícono
1. Clic derecho en `res` → **New → Image Asset**.
2. **Icon type:** Launcher Icons (Adaptive and Legacy).
3. **Foreground layer → Path:** elige `icono-512.png` (viene en este ZIP). Ajusta **Resize** a ~80 %.
4. **Background layer → Color:** `#0B3C78`.
5. **Next → Finish**.

## 4. Generar la APK firmada
1. **Build → Generate Signed App Bundle / APK → APK**.
2. Usa tu clave propia (como hiciste con `rutasur_v2.jks`, puede ser la misma o una nueva). Guarda bien la clave y sus contraseñas: para actualizar la app más adelante se necesita la **misma** clave.
3. Elige **release** → **Create**.
4. La APK queda en `app/release/app-release.apk`.

## 5. Probar en el celular
1. Instala la APK.
2. Abre la app: debe pedir el **PIN**.
3. En **Agregar foto**, la primera vez Android pide permiso de **cámara**: acepta.
4. Toma una foto de prueba y pulsa **Leer con IA**.

## Qué hace la APK
- Abre `https://ciscotramos.github.io/ReviewConformidad/` a pantalla completa.
- El botón de foto de la app abre la **cámara**; un botón sin cámara abre la **galería** (varias fotos a la vez).
- Recuerda el PIN entre sesiones.
- Botón **atrás**: retrocede dentro de la app y, si no hay a dónde, la cierra.
- Sin internet: muestra un aviso con botón **Reintentar**.
- Las fotos se guardan solo temporalmente en el celular y se borran solas después de un día.

Si cambias el enlace de GitHub Pages, solo modifica la línea `APP_URL` en `MainActivity.kt` y vuelve a generar la APK.
