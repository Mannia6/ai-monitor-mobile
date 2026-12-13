import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// Vydavatelský klíč mimo Git: keystore.properties se storeFile, storePassword, keyAlias, keyPassword.
val releaseKey = rootProject.file("keystore.properties").takeIf { it.isFile }?.let { file ->
    Properties().apply { file.inputStream().use { load(it) } }
}

android {
    namespace = "cz.aimonitor.mobile"
    compileSdk { version = release(37) }

    defaultConfig {
        applicationId = "cz.aimonitor.mobile"
        minSdk = 26
        targetSdk = 37
        versionCode = 5
        versionName = "0.4.0"
    }

    signingConfigs {
        releaseKey?.let { key ->
            create("release") {
                storeFile = rootProject.file(key.getProperty("storeFile"))
                storePassword = key.getProperty("storePassword")
                keyAlias = key.getProperty("keyAlias")
                keyPassword = key.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // Bez keystore.properties vznikne nepodepsané APK, které nejde omylem vydat ani nainstalovat.
            signingConfig = signingConfigs.findByName("release")
            optimization { enable = false }
        }
        // Jen pro vlastní telefon: bez ladění, podepsané místním ladicím klíčem. Nešířit.
        create("personal") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    buildFeatures { compose = true }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        // Robolectric na Javě 17+ potřebuje přístup k vnitřkům JVM.
        unitTests.all { test ->
            test.jvmArgs(listOf("java.base/java.io", "java.base/java.lang", "java.base/java.util", "java.base/jdk.internal.access").map { "--add-opens=$it=ALL-UNNAMED" })
        }
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.runtime.ktx)

    testImplementation(libs.junit)
    testImplementation(libs.json)
    testImplementation(libs.robolectric)
    testImplementation(libs.test.core)
}
