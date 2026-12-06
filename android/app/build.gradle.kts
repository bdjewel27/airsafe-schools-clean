plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("io.gitlab.arturbosch.detekt")
    id("org.jlleitschuh.gradle.ktlint")
    id("com.google.devtools.ksp")
    id("com.google.dagger.hilt.android")
}

android {
    namespace = "com.airsafe.schools"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.airsafe.schools"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "LAN_BASE_URL", "\"\"")
        buildConfigField("String", "USB_BASE_URL", "\"\"")
    }

    val keystorePassword =
        System.getenv("AIRSAFE_KEYSTORE_PASSWORD")
            ?: (project.findProperty("AIRSAFE_KEYSTORE_PASSWORD") as String?)
    val keyPassword =
        System.getenv("AIRSAFE_KEY_PASSWORD")
            ?: (project.findProperty("AIRSAFE_KEY_PASSWORD") as String?)
    val keyAlias =
        System.getenv("AIRSAFE_KEY_ALIAS")
            ?: (project.findProperty("AIRSAFE_KEY_ALIAS") as String?)
            ?: "airsafe"

    val hasReleaseSigning = !keystorePassword.isNullOrBlank() && !keyPassword.isNullOrBlank()

    signingConfigs {
        getByName("debug") {
            enableV1Signing = true
            enableV2Signing = true
        }
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file("airsafe-release.jks")
                storePassword = keystorePassword
                this.keyAlias = keyAlias
                this.keyPassword = keyPassword
            }
        }
    }

    buildTypes {
        debug {
            buildConfigField("String", "LAN_BASE_URL", "\"http://192.168.31.37:3000/\"")
            buildConfigField("String", "USB_BASE_URL", "\"http://127.0.0.1:3000/\"")
        }
        release {
            buildConfigField("String", "LAN_BASE_URL", "\"\"")
            buildConfigField("String", "USB_BASE_URL", "\"\"")
            isMinifyEnabled = true
            isShrinkResources = true
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    gradle.taskGraph.whenReady {
        val hasReleaseTask =
            allTasks.any { task ->
                val name = task.name
                name.equals("assembleRelease", ignoreCase = true) ||
                    name.equals("bundleRelease", ignoreCase = true) ||
                    name.equals("packageRelease", ignoreCase = true) ||
                    name.startsWith("packageReleaseBundle", ignoreCase = true)
            }
        val hasReleaseParam =
            gradle.startParameter.taskNames.any {
                it.contains("Release", ignoreCase = true) && !it.contains("Test", ignoreCase = true)
            }
        val isReleaseRequested = hasReleaseTask || hasReleaseParam
        if (isReleaseRequested && !hasReleaseSigning) {
            throw GradleException(
                "FAIL-CLOSED (Hard Gate 1): AIRSAFE_KEYSTORE_PASSWORD and " +
                    "AIRSAFE_KEY_PASSWORD environment variables or project properties are required for release build.",
            )
        }
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = true
        disable += listOf("GradleDependency", "OldTargetApi")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

detekt {
    buildUponDefaultConfig = true
    allRules = false
    ignoreFailures = false
}

tasks.withType<io.gitlab.arturbosch.detekt.Detekt>().configureEach {
    jvmTarget = "17"
    ignoreFailures = false
}

ktlint {
    android.set(true)
    ignoreFailures.set(false)
}

dependencies {
    // Core Android & Lifecycle
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")

    // Jetpack Compose & Material 3
    implementation(platform("androidx.compose:compose-bom:2024.11.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    // Networking (Retrofit & OkHttp)
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.squareup.retrofit2:converter-gson:2.11.0")
    implementation("com.squareup.okhttp3:logging-interceptor:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")

    // Firebase Cloud Messaging (F-06: Background Push & Alert Delivery)
    implementation("com.google.firebase:firebase-messaging:24.1.0")

    // Hilt (Dependency Injection)
    implementation("com.google.dagger:hilt-android:2.51.1")
    ksp("com.google.dagger:hilt-android-compiler:2.51.1")

    // Room Database
    val roomVersion = "2.6.1"
    implementation("androidx.room:room-runtime:$roomVersion")
    implementation("androidx.room:room-ktx:$roomVersion")
    ksp("androidx.room:room-compiler:$roomVersion")

    // DataStore Preferences
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // Testing
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation(platform("androidx.compose:compose-bom:2024.11.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
