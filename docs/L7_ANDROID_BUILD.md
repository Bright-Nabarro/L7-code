# L7 Code Android Local APK Build Guide

This guide builds a standalone **L7 Code Android APK** (`com.l7.code`, URL scheme `l7code://`) locally — without GitHub Actions or EAS cloud builds.

## Prerequisites

1. **Node.js 24+** and **pnpm 10+** (`pnpm install` at repo root).
2. **JDK 17** (Android Gradle Plugin / React Native 0.88 requires JDK 17; set `JAVA_HOME`).
   - Windows (winget): `winget install EclipseAdoptium.Temurin.17.JDK`
   - Fedora / Linux: `sudo dnf install java-17-openjdk-devel`
3. **Android SDK** (Command-line Tools + Platform SDK 36/37 + Build Tools 37 + NDK):
   - Install via Android Studio **or** Android Command Line Tools (`cmdline-tools`).
   - Set `ANDROID_HOME` (e.g. `C:\Users\<you>\AppData\Local\Android\Sdk` on Windows or `$HOME/Android/Sdk` on Linux) and add `$ANDROID_HOME/platform-tools` to `PATH`.
   - Install required packages:
     ```bash
     sdkmanager --licenses
     sdkmanager "platform-tools" "platforms;android-36" "platforms;android-37.0" "build-tools;36.0.0" "build-tools;37.0.0" "ndk;27.1.12297006" "cmake;3.22.1"
     ```

## Alternative: Local Container Build (Docker / `wslc`)

If you prefer not to install JDK or the Android SDK directly on your host machine, you can build the signed APK inside an Ubuntu 24.04 container using Docker or Windows `wslc`:

1. Create a builder image with Temurin JDK 17, Node.js 24, `pnpm`, and Android `cmdline-tools` (`platforms;android-36`, `platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006`, `cmake;3.22.1`).
2. Mount a persistent host cache directory (storing `gradle/`, `pnpm-store/`, `keystore/`, and `out/`) to `/cache` so subsequent rebuilds reuse cached dependencies and the same release signing key.
3. Inside the container, unpack a clean `git archive` of the `l7` branch, run `pnpm install`, `APP_VARIANT=production EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --clean --platform android`, and:
   ```bash
   cd apps/mobile/android
   ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
   ```
4. Sign and verify with `apksigner` and export the `.apk` + `.sha256` to `/cache/out`.

## 1. Generate the Native Android Project

From the repository root:

```bash
cd apps/mobile
APP_VARIANT=production EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --clean --platform android
```

On PowerShell (Windows):

```powershell
cd apps/mobile
$env:APP_VARIANT = "production"
$env:EXPO_NO_GIT_STATUS = "1"
pnpm exec expo prebuild --clean --platform android
```

## 2. Build a Standalone APK

### Debug APK (fastest, works immediately on any Android phone)

```bash
cd apps/mobile/android
./gradlew assembleDebug
```

Output: `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`

### Signed Release APK

1. Generate a personal keystore once (keep it outside git, e.g. `~/.l7/android-release.keystore`):
   ```bash
   keytool -genkeypair -v -storetype PKCS12 \
     -keystore ~/.l7/android-release.keystore \
     -alias l7code -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Build the release APK:
   ```bash
   cd apps/mobile/android
   ./gradlew assembleRelease
   ```
   (Configure `signingConfigs.release` in `apps/mobile/android/app/build.gradle` or sign with `apksigner`.)

Output: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`

## 3. Install & Sign In on Phone

1. Install via USB (`adb install -r app-release.apk`) or transfer the APK to your Android device.
2. Open **L7 Code** → **Settings** → **L7 Connect** → **Sign in**.
3. Enter your self-hosted L7 Connect URL (e.g. `https://connect.example.com`), username, and password.
4. All online L7 Code computers under your account appear automatically in **Environments** — tap any machine to connect and control it remotely.
