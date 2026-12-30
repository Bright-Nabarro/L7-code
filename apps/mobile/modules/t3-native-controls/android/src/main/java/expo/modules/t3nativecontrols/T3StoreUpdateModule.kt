package expo.modules.t3nativecontrols

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3StoreUpdateModule : Module() {
  private val downloadInFlight = AtomicBoolean(false)

  override fun definition() = ModuleDefinition {
    Name("T3StoreUpdate")

    Events("onApkDownloadProgress")

    // The newer version code Google Play offers, or null. Rejects when Play did not install the app.
    AsyncFunction("readVersionCode") { promise: Promise ->
      val context = appContext.reactContext ?: error("The app is not active.")
      AppUpdateManagerFactory.create(context).appUpdateInfo
        .addOnSuccessListener { info ->
          val available = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE
          promise.resolve(if (available) info.availableVersionCode() else null)
        }
        .addOnFailureListener { error ->
          promise.reject("ERR_STORE_UPDATE", error.message, error)
        }
    }

    Function("canRequestPackageInstalls") {
      val context = appContext.reactContext ?: error("The app is not active.")
      canInstallPackages(context)
    }

    AsyncFunction("openInstallPermissionSettings") {
      val context = appContext.reactContext ?: error("The app is not active.")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val intent = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:${context.packageName}")
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val activity = appContext.currentActivity
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          context.startActivity(intent)
        }
      }
    }

    AsyncFunction("downloadAndVerifyApk").Coroutine { apkUrl: String, expectedSha256: String? ->
      val context = appContext.reactContext ?: error("The app is not active.")
      check(downloadInFlight.compareAndSet(false, true)) {
        "An update download is already in progress."
      }
      try {
        withContext(Dispatchers.IO) {
          downloadAndVerifyApkFile(context, apkUrl, expectedSha256) { received, total ->
            val progress = if (total > 0L) (received.toDouble() / total.toDouble()).coerceIn(0.0, 1.0) else -1.0
            sendEvent(
              "onApkDownloadProgress",
              mapOf(
                "receivedBytes" to received.toDouble(),
                "totalBytes" to total.toDouble(),
                "progress" to progress
              )
            )
          }
        }
      } finally {
        downloadInFlight.set(false)
      }
    }

    AsyncFunction("installApk") { filePath: String ->
      val context = appContext.reactContext ?: error("The app is not active.")
      val updatesDir = File(context.cacheDir, UPDATES_DIR_NAME).canonicalFile
      val apkFile = File(filePath).canonicalFile
      require(apkFile.isFile && apkFile.name.endsWith(".apk")) {
        "The downloaded update package is no longer available."
      }
      require(apkFile.path.startsWith(updatesDir.path + File.separator)) {
        "Update package must reside in the app updates cache."
      }
      if (!canInstallPackages(context)) {
        "permission-required"
      } else {
        val contentUri = FileProvider.getUriForFile(
          context,
          "${context.packageName}.FileSystemFileProvider",
          apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(contentUri, APK_MIME_TYPE)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val activity = appContext.currentActivity
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          context.startActivity(intent)
        }
        "launched"
      }
    }

    AsyncFunction("clearDownloadedApk").Coroutine<Unit> {
      if (downloadInFlight.get()) return@Coroutine
      val context = appContext.reactContext ?: return@Coroutine
      withContext(Dispatchers.IO) {
        File(context.cacheDir, UPDATES_DIR_NAME).deleteRecursively()
        Unit
      }
    }
  }
}

private const val UPDATES_DIR_NAME = "updates"
private const val APK_FILE_NAME = "l7-update.apk"
private const val APK_PART_FILE_NAME = "l7-update.apk.part"
private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
private const val MAX_REDIRECTS = 5
private const val DOWNLOAD_BUFFER_BYTES = 64 * 1024
private const val PROGRESS_INTERVAL_MS = 150L
private val SHA256_HEX_REGEX = Regex("^[0-9a-f]{64}$")

private fun canInstallPackages(context: Context): Boolean =
  Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

private fun openHttpsConnectionFollowingRedirects(initialUrl: String): HttpURLConnection {
  var currentUrl = initialUrl
  repeat(MAX_REDIRECTS + 1) {
    val parsed = URL(currentUrl)
    require(parsed.protocol.equals("https", ignoreCase = true)) {
      "Update downloads require HTTPS."
    }
    val connection = (parsed.openConnection() as HttpURLConnection).apply {
      instanceFollowRedirects = false
      connectTimeout = 20_000
      readTimeout = 30_000
      requestMethod = "GET"
      setRequestProperty("User-Agent", "L7-Code-Android")
      setRequestProperty("Accept", "application/octet-stream")
    }
    val status = try {
      connection.responseCode
    } catch (error: Throwable) {
      connection.disconnect()
      throw error
    }
    if (status in setOf(301, 302, 303, 307, 308)) {
      val location = try {
        connection.getHeaderField("Location")
      } finally {
        connection.disconnect()
      }
      require(!location.isNullOrBlank()) { "Update redirect missing Location header." }
      currentUrl = URL(parsed, location).toString()
      return@repeat
    }
    if (status != HttpURLConnection.HTTP_OK) {
      connection.disconnect()
      error("Update download failed with HTTP $status.")
    }
    return connection
  }
  error("Too many redirects while downloading update.")
}

private fun downloadAndVerifyApkFile(
  context: Context,
  apkUrl: String,
  expectedSha256: String?,
  onProgress: (receivedBytes: Long, totalBytes: Long) -> Unit
): String {
  val normalizedExpected = expectedSha256?.let { raw ->
    val trimmed = raw.trim().lowercase()
    require(SHA256_HEX_REGEX.matches(trimmed)) {
      "Expected update checksum is invalid."
    }
    trimmed
  }
  val updatesDir = File(context.cacheDir, UPDATES_DIR_NAME).apply { mkdirs() }
  val partFile = File(updatesDir, APK_PART_FILE_NAME)
  val targetFile = File(updatesDir, APK_FILE_NAME)
  if (partFile.exists()) partFile.delete()

  val connection = openHttpsConnectionFollowingRedirects(apkUrl)
  try {
    val totalBytes = connection.contentLengthLong
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(DOWNLOAD_BUFFER_BYTES)
    var receivedBytes = 0L
    var lastEmitAt = 0L

    connection.inputStream.use { input ->
      partFile.outputStream().use { output ->
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          output.write(buffer, 0, read)
          digest.update(buffer, 0, read)
          receivedBytes += read
          val now = SystemClock.elapsedRealtime()
          if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
            lastEmitAt = now
            onProgress(receivedBytes, totalBytes)
          }
        }
        output.flush()
      }
    }
    onProgress(receivedBytes, if (totalBytes > 0L) totalBytes else receivedBytes)

    check(receivedBytes > 0L) {
      "Downloaded update package was empty."
    }
    if (totalBytes > 0L) {
      check(receivedBytes == totalBytes) {
        "Downloaded update package was incomplete ($receivedBytes of $totalBytes bytes)."
      }
    }

    val actualHex = digest.digest().joinToString("") { "%02x".format(it) }
    if (normalizedExpected != null && actualHex != normalizedExpected) {
      error("Downloaded update failed integrity check.")
    }
    if (targetFile.exists() && !targetFile.delete()) {
      error("Could not replace previous downloaded update.")
    }
    if (!partFile.renameTo(targetFile)) {
      error("Could not finalize downloaded update.")
    }
    return targetFile.absolutePath
  } catch (error: Throwable) {
    partFile.delete()
    throw error
  } finally {
    connection.disconnect()
  }
}
