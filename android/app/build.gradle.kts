plugins {
    id("com.android.application")
}

android {
    namespace = "com.hanmos.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.hanmos.android"
        // Android 9. The first that turns photos the right way up by itself.
        minSdk = 28
        targetSdk = 36
        versionCode = 2
        versionName = "0.1.1"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Reads the QR code on the phone itself, without Google Play.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    // It asks for the camera with this, but does not say that it needs it.
    implementation("androidx.core:core:1.17.0")

    testImplementation("junit:junit:4.13.2")
    // The one inside Android does nothing in a test on a PC.
    testImplementation("org.json:json:20250517")
}
