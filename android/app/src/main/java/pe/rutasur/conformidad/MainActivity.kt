package pe.rutasur.conformidad

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Review Conformidad — Ruta Sur S.A.C.
 * Abre la página de GitHub Pages (que muestra la app de Apps Script) y permite
 * que los botones de la página abran la cámara o la galería.
 */
class MainActivity : AppCompatActivity() {

    // Enlace de GitHub Pages. Si cambia, solo se modifica esta línea.
    private val APP_URL = "https://ciscotramos.github.io/ReviewConformidad/"

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var ultimoAtras = 0L
    private var avisoSalir: Toast? = null
    private var cameraUri: Uri? = null

    // Lector de texto de Google (ML Kit) que corre en el celular: gratis, sin internet.
    private val lector by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

    /**
     * La página llama a ReviewLector.leer(fotoBase64) y recibe cada palabra con su posición, en el
     * mismo formato que Google Cloud Vision, para que el servidor arme las filas por posición.
     * Se prueba la foto derecha y girada (las hojas suelen fotografiarse de costado) y se queda con
     * el giro que encuentra más códigos de barras. Si algo falla devuelve "" y la app usa los otros lectores.
     */
    inner class LectorTexto {
        @JavascriptInterface
        fun disponible(): Boolean = true

        @JavascriptInterface
        fun leer(base64: String): String {
            return try {
                val bytes = Base64.decode(base64.substringAfter(","), Base64.DEFAULT)
                val foto = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return ""
                var mejor: JSONArray? = null
                var mejorCodigos = -1
                var mejorGiro = 0
                val codigo = Regex("\\d{12,13}")
                for (giro in intArrayOf(0, 90, 270, 180)) {
                    val texto = Tasks.await(lector.process(InputImage.fromBitmap(foto, giro)), 20, TimeUnit.SECONDS)
                    val palabras = JSONArray()
                    var codigos = 0
                    for (bloque in texto.textBlocks) for (linea in bloque.lines) for (pal in linea.elements) {
                        val esquinas = pal.cornerPoints ?: continue
                        if (esquinas.size < 4) continue
                        val v = JSONArray()
                        for (p in esquinas) v.put(JSONObject().put("x", p.x).put("y", p.y))
                        val simbolo = JSONObject().put("text", pal.text)
                            .put("property", JSONObject().put("detectedBreak", JSONObject().put("type", "SPACE")))
                        palabras.put(JSONObject().put("boundingBox", JSONObject().put("vertices", v))
                            .put("symbols", JSONArray().put(simbolo)))
                        if (codigo.containsMatchIn(pal.text)) codigos++
                    }
                    if (codigos > mejorCodigos) { mejorCodigos = codigos; mejor = palabras; mejorGiro = giro }
                    if (codigos >= 3) break           // ya está derecha: no hace falta probar otros giros
                }
                val palabras = mejor ?: return ""
                val pagina = JSONObject().put("blocks", JSONArray().put(
                    JSONObject().put("paragraphs", JSONArray().put(JSONObject().put("words", palabras)))))
                JSONObject().put("lector", "mlkit").put("giro", mejorGiro)
                    .put("responses", JSONArray().put(JSONObject().put("fullTextAnnotation",
                        JSONObject().put("pages", JSONArray().put(pagina)))))
                    .toString()
            } catch (e: Exception) {
                ""
            }
        }
    }

    // Resultado de la cámara: devuelve la foto tomada a la página.
    private val takePicture = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri
        filePathCallback?.onReceiveValue(if (ok && uri != null) arrayOf(uri) else null)
        filePathCallback = null
    }

    // Resultado de la galería: una o varias fotos.
    private val pickImages = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        filePathCallback?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        filePathCallback = null
    }

    // Permiso de cámara (se pide solo la primera vez).
    private val requestCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            openCamera()
        } else {
            Toast.makeText(this, "Sin permiso de cámara no se pueden tomar fotos.", Toast.LENGTH_LONG).show()
            filePathCallback?.onReceiveValue(null)
            filePathCallback = null
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Pantalla completa respetando la barra de estado y la de navegación.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#264653")) }
        webView = WebView(this)
        root.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // para que recuerde el PIN
            allowFileAccess = false
            mediaPlaybackRequiresUserGesture = true
            // La pantalla no se amplía con dos dedos; solo la foto del visor (lo maneja la página)
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        // Lector de texto del celular disponible para la página (también dentro del marco de Apps Script)
        webView.addJavascriptInterface(LectorTexto(), "ReviewLector")

        // La app de Apps Script va dentro de un marco en GitHub Pages: necesita cookies de terceros.
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    view.loadDataWithBaseURL(null, PAGINA_SIN_INTERNET, "text/html", "UTF-8", null)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                if (params?.isCaptureEnabled == true) {
                    // Botón "Tomar foto": abre la cámara trasera.
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA)
                        == PackageManager.PERMISSION_GRANTED) openCamera()
                    else requestCamera.launch(Manifest.permission.CAMERA)
                } else {
                    // Botón "Galería": elegir una o varias fotos guardadas.
                    pickImages.launch("image/*")
                }
                return true
            }
        }

        // Atrás: retrocede dentro de la app; si no hay a dónde, cierra.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) { webView.goBack(); return }
                // Como en las otras apps: hay que pulsar atrás dos veces seguidas para salir
                val ahora = System.currentTimeMillis()
                if (ahora - ultimoAtras < 2000) {
                    avisoSalir?.cancel()
                    finish()
                } else {
                    ultimoAtras = ahora
                    avisoSalir = Toast.makeText(this@MainActivity, "Pulsa atrás otra vez para salir", Toast.LENGTH_SHORT)
                    avisoSalir?.show()
                }
            }
        })

        if (savedInstanceState != null) webView.restoreState(savedInstanceState)
        else webView.loadUrl(APP_URL)
    }

    private fun openCamera() {
        try {
            val dir = File(cacheDir, "fotos").apply { mkdirs() }
            // Borra fotos viejas para no llenar el celular.
            dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.delete() }
            val file = File(dir, "conformidad_${System.currentTimeMillis()}.jpg")
            cameraUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            takePicture.launch(cameraUri!!)
        } catch (e: Exception) {
            Toast.makeText(this, "No se pudo abrir la cámara.", Toast.LENGTH_LONG).show()
            filePathCallback?.onReceiveValue(null)
            filePathCallback = null
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    // Página que se muestra si no hay internet; el botón vuelve a intentar.
    private val PAGINA_SIN_INTERNET = """
        <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
        <body style="font-family:sans-serif;background:#F6F5F0;display:flex;align-items:center;
                     justify-content:center;height:100vh;margin:0;text-align:center">
          <div style="padding:24px">
            <h2 style="color:#264653">Sin conexión</h2>
            <p>Revisa tu internet e inténtalo de nuevo.</p>
            <button onclick="location.href='$APP_URL'"
              style="padding:14px 28px;font-size:16px;border:0;border-radius:10px;
                     background:#264653;color:#fff">Reintentar</button>
          </div>
        </body></html>
    """.trimIndent()
}
