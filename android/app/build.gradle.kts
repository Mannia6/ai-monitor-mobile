plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "cz.aimonitor.mobile"
    compileSdk { version = release(37) }

    defaultConfig {
        applicationId = "cz.aimonitor.mobile"
        minSdk = 26
        targetSdk = 37
        versionCode = 2
        versionName = "0.2.0"
    }

    buildTypes {
        release {
            // Osobní instalace mimo obchod: podpis místním klíčem, ale sestavení bez ladění.
            signingConfig = signingConfigs.getByName("debug")
            optimization { enable = false }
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
