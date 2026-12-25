package com.hanmos.android

import android.content.Context
import android.net.ConnectivityManager
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/** A PC with Hanmos on it that has answered. [mine]: it knows this phone already, and has proved it. */
data class Found(val id: String, val name: String, val address: String, val mine: Boolean = false)

/** One network this phone is on: where everybody on it hears a call, and how to get a line there. */
class Road(val everybody: InetAddress, val tie: (DatagramSocket) -> Unit = {})

/** The same on every PC, see src/main/beacon.ts. */
private const val PORT = 4747
/** A call is easily lost on Wi-Fi, so it calls again and again. */
private const val AGAIN_MS = 900L

/** What a PC answers, if it did answer [ask] and came [from] there. The other half is answerTo in src/main/beacon.ts. */
fun heardFrom(said: String, from: String, ask: String, key: String = ""): Found? {
    val answer = try { JSONObject(said) } catch (_: JSONException) { return null }
    val port = answer.optInt("port")
    if (answer.optInt("hanmos") != 1 || answer.optString("ask") != ask || port !in 1..65535) return null
    val address = "$from:$port"
    val name = answer.optString("pc").filterNot { it.isISOControl() }.trim().take(40).ifEmpty { from }
    return Found(answer.optString("id"), name, address, key.isNotEmpty() && answer.optString("proof") == proof(key, "$ask $address"))
}

private fun proof(key: String, of: String): String {
    val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key.toByteArray(), "HmacSHA256")) }
    return Base64.getUrlEncoder().withoutPadding().encodeToString(mac.doFinal(of.toByteArray()))
}

/** Calls out on the Wi-Fi: is there a Hanmos here? With a [key], also: is it mine? */
class Search(private val roads: () -> List<Road>, private val key: String = "", private val port: Int = PORT, private val heard: (Found) -> Unit) {
    @Volatile private var stopped = false
    fun stop() { stopped = true }

    /** Goes on until it is stopped, or for this long. Not on the main thread. */
    fun run(forMs: Long = Long.MAX_VALUE / 2_000_000, goOn: () -> Boolean = { true }) {
        // Whoever answers has to say this too. It cannot be an answer from yesterday.
        val ask = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(18).also(SecureRandom()::nextBytes))
        val call = JSONObject().put("hanmos", 1).put("ask", ask).toString().toByteArray()
        val end = now() + forMs
        while (!stopped && goOn() && now() < end) {
            // Asked for each time: the Wi-Fi may just have been turned on.
            val lines = roads().mapNotNull { call(it, call) }
            val again = minOf(now() + AGAIN_MS, end)
            while (!stopped && goOn() && now() < again) {
                if (lines.isEmpty()) Thread.sleep(50)
                for (line in lines) listen(line, ask)?.let(heard)
            }
            lines.forEach { it.close() }
        }
    }

    private fun now() = System.nanoTime() / 1_000_000

    private fun call(road: Road, what: ByteArray): DatagramSocket? {
        val line = DatagramSocket(null as InetSocketAddress?)
        try {
            line.bind(InetSocketAddress(0))
            line.broadcast = true
            line.soTimeout = 50
            road.tie(line)
            line.send(DatagramPacket(what, what.size, road.everybody, port))
            return line
        } catch (_: IOException) {
            // That network has just gone, or a VPN does not let anything past it.
            line.close()
            return null
        }
    }

    private fun listen(line: DatagramSocket, ask: String): Found? {
        val room = DatagramPacket(ByteArray(1024), 1024)
        try {
            line.receive(room)
        } catch (_: SocketTimeoutException) {
            return null
        } catch (_: IOException) {
            Thread.sleep(50)
            return null
        }
        return heardFrom(String(room.data, 0, room.length), room.address.hostAddress.orEmpty(), ask, key)
    }
}

/**
 * Every Wi-Fi and cable this phone is on, and its own hotspot. As in [wayTo],
 * a Wi-Fi without internet has to be asked for by name. Mobile data has nobody
 * else on it to call.
 */
@Suppress("DEPRECATION")
fun roads(context: Context): List<Road> {
    val about = context.getSystemService(ConnectivityManager::class.java)
    val networks = about.allNetworks.map { it to about.getLinkProperties(it)?.linkAddresses.orEmpty().map { one -> one.address } }
    val all = try { NetworkInterface.getNetworkInterfaces()?.toList().orEmpty() } catch (_: IOException) { emptyList() }
    return all.filter { try { it.isUp && !it.isLoopback && !it.isPointToPoint } catch (_: IOException) { false } }
        .flatMap { it.interfaceAddresses }
        .filter { it.address is Inet4Address && it.broadcast != null }
        .map { one ->
            val near = networks.firstOrNull { (_, addresses) -> one.address in addresses }?.first
            Road(one.broadcast) { near?.bindSocket(it) }
        }
}
