plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "pe.rutasur.conformidad"
    compileSdk = 35

    defaultConfig {
        applicationId = "pe.rutasur.conformidad"
        minSdk = 29          // Android 10 o superior
        targetSdk = 35
        versionCode = 3
        versionName = "1.2"
    }

    // Firma para GitHub Actions: la clave llega por variables de entorno (secretos del repositorio).
    // En Android Studio no se usa: ahí se firma con "Generate Signed App Bundle / APK".
    val firmaArchivo = System.getenv("FIRMA_ARCHIVO")
    signingConfigs {
        if (firmaArchivo != null) {
            create("release") {
                storeFile = file(firmaArchivo)
                storePassword = System.getenv("FIRMA_CLAVE")
                keyAlias = System.getenv("FIRMA_ALIAS")
                keyPassword = System.getenv("FIRMA_CLAVE_ALIAS")
            }
        }
    }

    buildTypes {
        release {
            if (firmaArchivo != null) signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.google.android.material:material:1.12.0")
    // Lector de texto de Google dentro del celular (gratis, sin internet): arma las filas por posición
    implementation("com.google.mlkit:text-recognition:16.0.1")
}
