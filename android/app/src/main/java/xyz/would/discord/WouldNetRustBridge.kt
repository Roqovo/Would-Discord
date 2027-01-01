package xyz.would.discord

import androidx.annotation.Keep

/**
 * Optional JNI bridge to the shared pure-Rust `would-net` core (`libwould_net_jni.so`).
 * Loads lazily and degrades cleanly to the Kotlin/Java stack when the native library
 * is unavailable on the current build.
 */
@Keep
object WouldNetRustBridge {
    @Volatile
    private var loadAttempted = false

    @Volatile
    private var available = false

    @Volatile
    private var loadError: String? = null

    fun ensureLoaded(): Boolean {
        if (loadAttempted) return available
        synchronized(this) {
            if (loadAttempted) return available
            loadAttempted = true
            try {
                System.loadLibrary("would_net_jni")
                available = true
            } catch (t: Throwable) {
                available = false
                loadError = t.message ?: t.javaClass.simpleName
            }
            return available
        }
    }

    fun isAvailable(): Boolean = ensureLoaded()

    fun getLoadError(): String? = loadError

    fun versionOrNull(): String? {
        if (!ensureLoaded()) return null
        return runCatching { nativeVersion() }.getOrNull()
    }

    fun isPrivateOrReservedIp(ip: String): Boolean? {
        if (!ensureLoaded()) return null
        return runCatching { nativeIsPrivateOrReservedIp(ip) }.getOrNull()
    }

    fun isDiscordHost(host: String): Boolean? {
        if (!ensureLoaded()) return null
        return runCatching { nativeIsDiscordHost(host) }.getOrNull()
    }

    fun startProxy(mode: String, splitAllHttps: Boolean = false): Int {
        if (!ensureLoaded()) return -1
        return runCatching { nativeStartProxy(mode, splitAllHttps) }.getOrDefault(-1)
    }

    fun setSplitMode(mode: String) {
        if (!ensureLoaded()) return
        runCatching { nativeSetSplitMode(mode) }
    }

    fun stopProxy() {
        if (!ensureLoaded()) return
        runCatching { nativeStopProxy() }
    }

    fun proxyPort(): Int {
        if (!ensureLoaded()) return 0
        return runCatching { nativeGetProxyPort() }.getOrDefault(0)
    }

    fun clearDnsCache(): Int {
        if (!ensureLoaded()) return 0
        return runCatching { nativeClearDnsCache() }.getOrDefault(0)
    }

    @JvmStatic
    private external fun nativeVersion(): String?

    @JvmStatic
    private external fun nativeIsPrivateOrReservedIp(ip: String): Boolean

    @JvmStatic
    private external fun nativeIsDiscordHost(host: String): Boolean

    @JvmStatic
    private external fun nativeStartProxy(mode: String, splitAllHttps: Boolean): Int

    @JvmStatic
    private external fun nativeSetSplitMode(mode: String)

    @JvmStatic
    private external fun nativeStopProxy()

    @JvmStatic
    private external fun nativeGetProxyPort(): Int

    @JvmStatic
    private external fun nativeClearDnsCache(): Int
}
