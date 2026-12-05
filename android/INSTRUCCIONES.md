# Review Conformidad: proyecto Android Studio

Proyecto completo y configurado. Abre `https://ciscotramos.github.io/ReviewConformidad/` a pantalla completa,
con cámara, galería, PIN recordado y botón atrás.

- Paquete: `pe.rutasur.conformidad`
- Android 10 o superior (minSdk 29), targetSdk 35
- Ícono adaptable ya generado (tablilla con código de barras y check, paleta B)
- Nombre bajo el ícono: **Review** (se cambia en `app/src/main/res/values/strings.xml`)

## 1. Abrir
1. Descomprime el ZIP en una carpeta fija (por ejemplo `Documentos/AndroidStudioProjects/ReviewConformidad`).
2. Android Studio → **File → Open** → elige la carpeta `ReviewConformidad` (la que tiene `settings.gradle.kts`).
3. Si pregunta **Trust project**, acepta.
4. Espera a que termine **Gradle Sync** (la primera vez descarga cosas y tarda unos minutos).
   - Si Android Studio ofrece **actualizar el Android Gradle Plugin**, puedes aceptar.

## 2. Probar (recomendado)
Conecta el celular por USB (depuración USB activa) → **▶ Run**.
Comprueba: pide el PIN, **Agregar foto** abre la cámara (la primera vez pide permiso), lee y valida.

## 3. APK firmada
1. **Build → Generate Signed App Bundle / APK → APK → Next**.
2. Elige tu clave (`rutasur_v2.jks` u otra nueva con **Create new**). Guarda el archivo y las contraseñas:
   para actualizar la app se necesita **la misma clave**.
3. **release → Create**.
4. La APK queda en `app/release/app-release.apk`.

## Cambios futuros
- **Enlace de la app**: línea `APP_URL` en `MainActivity.kt`.
- **Nueva versión de la APK**: sube `versionCode` (2, 3, …) y `versionName` en `app/build.gradle.kts`.
- Los cambios de pantalla (Apps Script) **no necesitan una APK nueva**: la app siempre carga la última versión publicada.
