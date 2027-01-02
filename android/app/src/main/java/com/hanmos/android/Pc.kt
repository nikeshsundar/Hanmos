package com.hanmos.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.Proxy
import java.net.URL
import java.net.URLEncoder
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** The PC at the other end: where it is, the certificate it is known by, and what lets this phone in there. */
data class Pc(val host: String, val line: Int, val pin: String, /** What the PC calls this phone. */ val phone: String = "", val key: String = "", val name: String = "") {
    companion object {
        private val KEY = Regex("""[\w-]{43}""")

        fun isKey(text: String) = KEY.matches(text)

        private val CODE = Regex("""http://(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})/#([\w-]{22,64})""")

        /**
         * Where the QR code leads, see showCode in src/main/index.ts. The key in it
         * is for the page in a browser. This app gets one of its own. Null: some other code.
         */
        fun placeIn(code: String): Pair<String, Int>? = CODE.matchEntire(code.trim())?.destructured?.let { (host, port) -> host to port.toInt() }
    }
}

/** The PC heard it and said no. [said]: and why, if it did. */
class Refused(val status: Int, val said: JSONObject? = null) : IOException("The PC said $status")

/** What is being sent cannot be read any further here. The PC has nothing to do with it. */
class Unreadable(val name: String, why: Throwable? = null) : Exception(name, why)

/** A Hanmos from before the line was encrypted. */
class TooOld : IOException("The PC has no line for this app")

/** It said one thing before and another after. Somebody is trying something. */
class Broken : IOException("The PC did not keep its promise")

/** This phone has asked to be let in. The number stands on both, so nobody lets in another one. */
class Knock(val id: String, val number: Int)

/** Nothing has moved for too long. */
private const val STUCK_MS = 25_000L

/** So much is sent once more after a break, for the PC to see that it is still the same file. As in src/main/arrival.ts. */
const val AGAIN = 65_536L

/**
 * One conversation with the PC (src/main/line.ts), over the Wi-Fi both are on.
 * It is encrypted, and only ever with the PC this phone knows.
 *
 * Everything here waits, so none of it may run on the main thread. Only [stop]
 * and [isStuck] may be called from anywhere.
 */
class Link(private var pc: Pc, private var open: (URL) -> HttpURLConnection) {
    @Volatile private var line: HttpURLConnection? = null
    @Volatile private var movedAt = 0L
    private var guard = Pinned.to(pc.pin)
    @Volatile var stopped = false
        private set

    fun stop() {
        stopped = true
        cut()
    }

    /** What is going on now ends at once. The next thing can begin. */
    fun cut() {
        torn = true
        // Closing it may wait for the network too, and a finger is waiting for the button.
        line?.let { thread { it.disconnect() } }
    }
    @Volatile private var torn = false

    /** Sending has no time limit of its own: with the Wi-Fi gone it would wait for a quarter of an hour. */
    fun isStuck(now: Long): Boolean = movedAt != 0L && now - movedAt > STUCK_MS

    /** Asks to be let in, without a key. [me]: what the PC shows. Both sides say their half of the number, see src/main/knock.ts. */
    fun knock(me: String): Knock {
        val first = ask("POST", "/link") { write(it, JSONObject().put("name", me)) }
        val mine = newNonce()
        val theirs = ask("POST", "/link/${first.getString("id")}") { write(it, JSONObject().put("nonce", mine)) }.getString("nonce")
        if (promiseOf(theirs) != first.getString("promise")) throw Broken()
        return Knock(first.getString("id"), numberOf(guard.pin, mine, theirs))
    }

    /** Waits for somebody at the PC to say yes. The answer comes with the key. */
    fun waitFor(knock: Knock): Pc {
        var lost = 0
        while (true) {
            val answer = try {
                ask("GET", "/link/${knock.id}", 25_000)
            } catch (why: IOException) {
                // The yes may have been said and got lost on the way.
                if (why is Refused || stopped || ++lost > 3) throw why
                Thread.sleep(500)
                continue
            }
            val key = answer.optString("key")
            if (Pc.isKey(key)) return pc.copy(pin = guard.pin, phone = answer.getString("phone"), key = key, name = answer.optString("pc"))
        }
    }

    /** The same PC, somewhere else. */
    fun moveTo(there: Pc, way: (URL) -> HttpURLConnection) {
        pc = there
        open = way
        guard = Pinned.to(there.pin)
    }

    /** Is it there, and does it still know this phone? Better to hear so before a long video than after. */
    fun hello(): Pc = pc.copy(name = ask("GET", "/hello").optString("pc"))

    /** It will not come back. The PC can forget its key. */
    fun bye() { ask("POST", "/bye") }

    /** Sends a text or a small file up, where it waits. Answers what the PC calls it. */
    fun send(name: String, from: InputStream, text: Boolean = false, moved: (Long) -> Unit): String =
        up("/send?name=" + URLEncoder.encode(name, "UTF-8").replace("+", "%20") + if (text) "&text" else "", from, moved).getString("id")

    /** Says which files are coming, before the first byte of them. Answers what the PC calls them. Refused with 507: it has no room for that. */
    fun expect(files: List<Pair<String, Long>>): List<String> {
        val all = JSONArray()
        for ((name, size) in files) all.put(JSONObject().put("name", name).put("size", size))
        val ids = ask("POST", "/sending") { write(it, JSONObject().put("files", all)) }.getJSONArray("ids")
        return List(files.size) { ids.getString(it) }
    }

    /** How much of it the PC has. Null: all of it. */
    fun soFar(id: String): Long? = ask("GET", "/send/$id").let { if (it.optBoolean("done")) null else it.getLong("have") }

    /** Goes on with a file. [from] begins at the byte [at]. */
    fun goOn(id: String, at: Long, from: InputStream, moved: (Long) -> Unit) { up("/send/$id?from=$at", from) { moved(at + it) } }

    /** They are not wanted there after all. */
    fun unsend(ids: List<String>) { ask("POST", "/unsend") { write(it, JSONObject().put("ids", JSONArray(ids))) } }

    private fun up(path: String, from: InputStream, moved: (Long) -> Unit): JSONObject {
        try {
            return ask("PUT", path) { line ->
                // In pieces, not so many bytes: what a gallery says about the size of a photo is not always true.
                line.setChunkedStreamingMode(64 * 1024)
                line.doOutput = true
                line.setRequestProperty("Content-Type", "application/octet-stream")
                movedAt = System.currentTimeMillis()
                pour(from, line) {
                    movedAt = System.currentTimeMillis()
                    moved(it)
                }
            }
        } finally {
            movedAt = 0
        }
    }

    /** Off the screen and onto the PC. It has all arrived when this comes back. Answers whether Ctrl+V pastes it there. */
    fun swipe(ids: List<String>): Boolean =
        // If Downloads is on another disk the PC has to copy them, and a virus scanner may want to read along.
        ask("POST", "/swipe", 300_000) { write(it, JSONObject().put("ids", JSONArray(ids))) }.optBoolean("paste")

    private fun write(line: HttpURLConnection, what: JSONObject) {
        val bytes = what.toString().toByteArray()
        line.doOutput = true
        line.setFixedLengthStreamingMode(bytes.size)
        line.setRequestProperty("Content-Type", "application/json")
        line.outputStream.use { it.write(bytes) }
    }

    private fun ask(method: String, path: String, wait: Int = 20_000, say: (HttpURLConnection) -> Unit = {}): JSONObject {
        val line = guard.guard(open(URL("https://${pc.host}:${pc.line}$path")))
        torn = false
        this.line = line
        try {
            if (stopped) throw IOException("Stopped")
            line.requestMethod = method
            line.connectTimeout = 6_000
            line.readTimeout = wait
            line.useCaches = false
            line.instanceFollowRedirects = false
            if (pc.key.isNotEmpty()) line.setRequestProperty("Authorization", "Hanmos ${pc.phone}.${pc.key}")
            say(line)
            val status = line.responseCode
            if (status != 200) throw Refused(status, if (status == 507) runCatching { JSONObject(line.errorStream.use { it.readBytes() }.decodeToString()) }.getOrNull() else null)
            return JSONObject(line.inputStream.use { it.readBytes() }.decodeToString())
        } catch (why: RuntimeException) {
            // [cut] closed the line in the middle of it, and the line stumbles over that now and then.
            throw if (torn || stopped) IOException("Stopped", why) else why
        } finally {
            this.line = null
            line.disconnect()
        }
    }
}

/**
 * All of it. If it cannot be read to the end, the line is cut and not closed:
 * the PC would take the half it has for the whole file.
 */
fun pour(from: InputStream, line: HttpURLConnection, moved: (Long) -> Unit = {}) {
    val part = ByteArray(64 * 1024)
    var sent = 0L
    val to = line.outputStream
    try {
        while (true) {
            val count = try { from.read(part) } catch (why: IOException) { throw Unreadable("", why) }
            if (count < 0) break
            to.write(part, 0, count)
            sent += count
            moved(sent)
        }
    } catch (why: Exception) {
        line.disconnect()
        throw why
    }
    to.close()
}

/** Past the first [count] bytes. A file jumps there. What comes from a cloud has to be read. */
fun InputStream.jump(count: Long) {
    var left = count
    while (left > 0) {
        val gone = skip(left)
        // At the end, or it does not feel like it just now.
        if (gone <= 0 && read() < 0) return
        left -= maxOf(gone, 1)
    }
}

/**
 * The way to the PC. A Wi-Fi without internet is not the one Android uses by
 * itself: it would look for the PC on mobile data. So the network that the PC is
 * on is asked for by name. Without one, this phone is the hotspot itself, and
 * the usual way is right. Or there is no Wi-Fi, and then it waits for one.
 */
fun wayTo(host: String, context: Context): (URL) -> HttpURLConnection {
    val near = networkTo(host, context)
    return { url ->
        if (near == null && isMobile(host, context)) throw ConnectException("There is only mobile data")
        (near?.openConnection(url, Proxy.NO_PROXY) ?: url.openConnection(Proxy.NO_PROXY)) as HttpURLConnection
    }
}

/**
 * Whether it would go over mobile data. A PC at a college can have an address
 * that is reached from anywhere, and a long film would cost a fortune.
 */
@Suppress("DEPRECATION")
fun isMobile(host: String, context: Context): Boolean {
    val about = context.getSystemService(ConnectivityManager::class.java)
    fun can(one: Network?, what: Int) = about.getNetworkCapabilities(one)?.hasTransport(what) == true
    val usual = about.activeNetwork
    // Whoever has a VPN to the PC wants to use it.
    if (!can(usual, NetworkCapabilities.TRANSPORT_CELLULAR) || can(usual, NetworkCapabilities.TRANSPORT_VPN)) return false
    // A phone that is a hotspot is on mobile data too, but the PC is right next to it.
    val mobile = about.allNetworks.filter { can(it, NetworkCapabilities.TRANSPORT_CELLULAR) }.mapNotNull { about.getLinkProperties(it)?.interfaceName }
    val there = InetAddress.getByName(host).address
    return NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().none { one ->
        one.name !in mobile && one.interfaceAddresses.any { sameNetwork(it.address.address, there, it.networkPrefixLength.toInt()) }
    }
}

@Suppress("DEPRECATION")
fun networkTo(host: String, context: Context): Network? {
    val about = context.getSystemService(ConnectivityManager::class.java)
    val there = InetAddress.getByName(host).address
    return about.allNetworks.firstOrNull { one ->
        // Mobile data can have the same kind of addresses as a Wi-Fi at home, 10.0.0.1 and so on.
        about.getNetworkCapabilities(one)?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) != true &&
            about.getLinkProperties(one)?.linkAddresses.orEmpty().any { sameNetwork(it.address.address, there, it.prefixLength) }
    }
}

/** Where the encrypted line is at the PC whose code was scanned. The only thing ever asked without encryption. */
fun lineAt(place: Pair<String, Int>, context: Context): Int {
    val (host, port) = place
    val one = wayTo(host, context)(URL("http://$host:$port/line"))
    one.connectTimeout = 6_000
    one.readTimeout = 6_000
    one.instanceFollowRedirects = false
    try {
        if (one.responseCode != 200) throw TooOld()
        val line = try { JSONObject(one.inputStream.use { it.readBytes() }.decodeToString()).optInt("line") } catch (_: JSONException) { 0 }
        return if (line in 1..65535) line else throw TooOld()
    } finally {
        one.disconnect()
    }
}

/** Whether two addresses begin with the same [bits] bits. */
fun sameNetwork(a: ByteArray, b: ByteArray, bits: Int): Boolean {
    if (a.size != b.size || bits <= 0) return false
    return (0 until minOf(bits, a.size * 8)).all { i -> ((a[i / 8].toInt() xor b[i / 8].toInt()) shr (7 - i % 8)) and 1 == 0 }
}
