package com.hanmos.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Proxy
import java.net.URL
import java.net.URLEncoder
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/** The PC at the other end: where it is, the secret that lets this phone in, and what it calls itself. */
data class Pc(val address: String, val key: String, val name: String = "") {
    val host get() = address.substringBefore(':')

    companion object {
        private val KEY = Regex("""[\w-]{22,64}""")

        fun isKey(text: String) = KEY.matches(text)

        private val CODE = Regex("""http://(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})/#([\w-]{22,64})""")

        /** What the QR code says, see showCode in src/main/index.ts. Null: some other code. */
        fun from(code: String): Pc? = CODE.matchEntire(code.trim())?.destructured?.let { (host, port, key) -> Pc("$host:$port", key) }
    }
}

/** The PC heard it and said no. */
class Refused(val status: Int) : IOException("The PC said $status")

/** A Hanmos from before there was an app. It would pair, and then not know what a swipe is. */
class TooOld : IOException("The PC did not say its name")

/** This phone has asked to be let in. The number stands on both, so nobody lets in another one. */
class Knock(val id: String, val number: Int)

/** Nothing has moved for too long. */
private const val STUCK_MS = 25_000L

/**
 * One conversation with the PC. It is the same small web server that the page
 * talks to (src/main/link.ts), over the Wi-Fi both are on.
 *
 * Everything here waits, so none of it may run on the main thread. Only [stop]
 * and [isStuck] may be called from anywhere.
 */
class Link(private var pc: Pc, private var open: (URL) -> HttpURLConnection) {
    @Volatile private var line: HttpURLConnection? = null
    @Volatile private var movedAt = 0L
    @Volatile var stopped = false
        private set

    fun stop() {
        stopped = true
        // Closing it may wait for the network too, and a finger is waiting for the button.
        line?.let { thread { it.disconnect() } }
    }

    /** Sending has no time limit of its own: with the Wi-Fi gone it would wait for a quarter of an hour. */
    fun isStuck(now: Long): Boolean = movedAt != 0L && now - movedAt > STUCK_MS

    /** Shows the key. The answer is the PC's own name. */
    fun pair(): Pc {
        val answer = ask("POST", "/pair") { write(it, JSONObject().put("key", pc.key).put("app", true)) }
        if (!answer.has("pc")) throw TooOld()
        return pc.copy(name = answer.getString("pc"))
    }

    /** Asks to be let in, without a key. [me]: what the PC shows. */
    fun knock(me: String): Knock = ask("POST", "/knock") { write(it, JSONObject().put("name", me)) }.let { Knock(it.getString("id"), it.getInt("number")) }

    /** Waits for somebody at the PC to say yes. The answer comes with the key. */
    fun waitFor(knock: Knock): Pc {
        var lost = 0
        while (true) {
            val answer = try {
                ask("GET", "/knock/${knock.id}", 25_000)
            } catch (why: IOException) {
                // The yes may have been said and got lost on the way.
                if (why is Refused || stopped || ++lost > 3) throw why
                Thread.sleep(500)
                continue
            }
            val key = answer.optString("key")
            if (Pc.isKey(key)) return pc.copy(key = key, name = answer.optString("pc"))
        }
    }

    /** The same PC, somewhere else. */
    fun moveTo(there: Pc, way: (URL) -> HttpURLConnection) {
        pc = there
        open = way
    }

    /** Is it there, and does it still know this phone? Better to hear so before a long video than after. */
    fun hello(): Pc = pc.copy(name = ask("GET", "/hello").optString("pc"))

    /** Sends one file up, where it waits. Answers what the PC calls it. */
    fun send(name: String, from: InputStream, text: Boolean = false, moved: (Long) -> Unit): String {
        // A Hanmos from before 0.2 looks at the name only, and saves the text as a file.
        val path = "/send?name=" + URLEncoder.encode(if (text) "$name.txt" else name, "UTF-8").replace("+", "%20") + if (text) "&text" else ""
        try {
            return ask("PUT", path) { line ->
                // In pieces, not so many bytes: what a gallery says about the size of a photo is not always true.
                line.setChunkedStreamingMode(64 * 1024)
                line.doOutput = true
                line.setRequestProperty("Content-Type", "application/octet-stream")
                movedAt = System.currentTimeMillis()
                line.outputStream.use { to ->
                    val part = ByteArray(64 * 1024)
                    var sent = 0L
                    while (true) {
                        val count = from.read(part)
                        if (count < 0) break
                        to.write(part, 0, count)
                        sent += count
                        movedAt = System.currentTimeMillis()
                        moved(sent)
                    }
                }
            }.getString("id")
        } finally {
            movedAt = 0
        }
    }

    /** Off the screen and onto the PC. It has all arrived when this comes back. Answers whether Ctrl+V pastes it there. */
    fun swipe(ids: List<String>): Boolean =
        // The PC copies them first, and a virus scanner may want to read along.
        ask("POST", "/swipe", 300_000) { write(it, JSONObject().put("ids", JSONArray(ids))) }.optBoolean("paste")

    private fun write(line: HttpURLConnection, what: JSONObject) {
        val bytes = what.toString().toByteArray()
        line.doOutput = true
        line.setFixedLengthStreamingMode(bytes.size)
        line.setRequestProperty("Content-Type", "application/json")
        line.outputStream.use { it.write(bytes) }
    }

    private fun ask(method: String, path: String, wait: Int = 20_000, say: (HttpURLConnection) -> Unit = {}): JSONObject {
        val line = open(URL("http://${pc.address}$path"))
        this.line = line
        try {
            if (stopped) throw IOException("Stopped")
            line.requestMethod = method
            line.connectTimeout = 6_000
            line.readTimeout = wait
            line.useCaches = false
            line.instanceFollowRedirects = false
            line.setRequestProperty("Cookie", "hanmos=${pc.key}")
            say(line)
            val status = line.responseCode
            if (status != 200) throw Refused(status)
            return JSONObject(line.inputStream.use { it.readBytes() }.decodeToString())
        } catch (why: RuntimeException) {
            // [stop] closed the line in the middle of it, and the line stumbles over that now and then.
            throw if (stopped) IOException("Stopped", why) else why
        } finally {
            this.line = null
            line.disconnect()
        }
    }
}

/**
 * The way to the PC. A Wi-Fi without internet is not the one Android uses by
 * itself: it would look for the PC on mobile data. So the network that the PC is
 * on is asked for by name. Without one, this phone is the hotspot itself, and
 * the usual way is right.
 */
@Suppress("DEPRECATION")
fun wayTo(host: String, context: Context): (URL) -> HttpURLConnection {
    val about = context.getSystemService(ConnectivityManager::class.java)
    val there = InetAddress.getByName(host).address
    val near: Network? = about.allNetworks.firstOrNull { one ->
        about.getLinkProperties(one)?.linkAddresses.orEmpty().any { sameNetwork(it.address.address, there, it.prefixLength) }
    }
    return { url -> (near?.openConnection(url, Proxy.NO_PROXY) ?: url.openConnection(Proxy.NO_PROXY)) as HttpURLConnection }
}

/** Whether two addresses begin with the same [bits] bits. */
fun sameNetwork(a: ByteArray, b: ByteArray, bits: Int): Boolean {
    if (a.size != b.size || bits <= 0) return false
    return (0 until minOf(bits, a.size * 8)).all { i -> ((a[i / 8].toInt() xor b[i / 8].toInt()) shr (7 - i % 8)) and 1 == 0 }
}
