package com.hanmos.android

import android.annotation.SuppressLint
import android.net.Network
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager

fun letters64(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
fun newNonce(): String = letters64(ByteArray(32).also(SecureRandom()::nextBytes))

private fun hash(vararg parts: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(parts.joinToString(" ").toByteArray())

/** The number that both screens show. The same as numberOf in src/main/knock.ts, where it says why. */
fun numberOf(pin: String, phone: String, pc: String): Int = 1000 + ((ByteBuffer.wrap(hash("number", pin, phone, pc)).int.toLong() and 0xffffffffL) % 9000).toInt()

/** What the PC gives before this phone has said its half, so that it cannot pick its own to suit. */
fun promiseOf(nonce: String): String = letters64(hash("promise", nonce))

/** Another PC than the one this phone knows, or somebody in between. */
class Stranger : CertificateException("Not the PC this phone is linked with")

/**
 * Knows one PC by its certificate. Nobody vouches for a PC at home, so the usual
 * check would say no to all of them. This one is stricter: it is exactly this
 * certificate or nothing.
 *
 * Without a [pin] it takes the first one it sees and holds on to that. Then the
 * number on both screens has to show that it was the right one.
 */
@SuppressLint("CustomX509TrustManager")
class Pinned(pin: String = "") : X509TrustManager {
    @Volatile var pin = pin
        private set

    @Synchronized
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, kind: String?) {
        val first = chain?.firstOrNull() ?: throw Stranger()
        val seen = letters64(MessageDigest.getInstance("SHA-256").digest(first.encoded))
        if (pin.isEmpty()) pin = seen
        else if (!MessageDigest.isEqual(pin.toByteArray(), seen.toByteArray())) throw Stranger()
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, kind: String?) = throw CertificateException("This is no server")
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    /** One for each PC: a line that is taken up again is not checked again, so they must not share their memory. */
    private val factory = SSLContext.getInstance("TLS").apply { init(null, arrayOf(this@Pinned), SecureRandom()) }.socketFactory
    /** It has no name, and its address changes. The certificate has said already who it is. */
    private val anyName = HostnameVerifier { _, _ -> true }

    fun guard(line: HttpURLConnection): HttpURLConnection {
        // Nothing goes out without it.
        (line as HttpsURLConnection).run {
            sslSocketFactory = factory
            hostnameVerifier = anyName
        }
        return line
    }

    /** A line that is not for asking one thing but stays open. [near]: the network it has to go through. */
    fun call(host: String, port: Int, near: Network?, calling: (Socket) -> Unit): SSLSocket {
        val line = near?.socketFactory?.createSocket() ?: Socket(Proxy.NO_PROXY)
        calling(line)
        try {
            line.connect(InetSocketAddress(host, port), 5_000)
            line.soTimeout = 15_000
            return (factory.createSocket(line, host, port, true) as SSLSocket).apply { startHandshake() }
        } catch (why: IOException) {
            line.close()
            throw why
        }
    }

    companion object {
        private var last: Pinned? = null

        /** The same one for the same PC, so that lines can be used again. */
        @Synchronized
        fun to(pin: String): Pinned = last?.takeIf { it.pin == pin && pin.isNotEmpty() } ?: Pinned(pin).also { last = it }
    }
}
