package com.hanmos.android

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import javax.net.ssl.SSLContext
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Long files over a line that breaks. The PC's half is in src/main/arrival.ts, and here it is a small copy of it. */
class CourierTest {
    private lateinit var server: HttpsServer
    private val heard = mutableListOf<String>()
    private val here = mutableMapOf<String, ByteArrayOutputStream>()
    private val done = mutableSetOf<String>()
    /** After so many bytes of the next ones, the Wi-Fi is gone. */
    private val cuts = ArrayDeque<Int>()
    private var room = Long.MAX_VALUE
    private var old = false

    @Before fun open() {
        server = HttpsServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.httpsConfigurator = HttpsConfigurator(SSLContext.getInstance("TLS").apply { init(PcKeys.mine.managers, null, null) })
        server.executor = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
        server.createContext("/") { one -> synchronized(this) { hear(one) } }
        server.start()
    }
    @After fun close() = server.stop(0)

    private fun hear(one: HttpExchange) {
        val what = "${one.requestMethod} ${one.requestURI}"
        heard += what
        fun say(status: Int, text: String) {
            one.requestBody.readBytes()
            val bytes = text.toByteArray()
            one.sendResponseHeaders(status, bytes.size.toLong())
            one.responseBody.use { it.write(bytes) }
        }
        val id = one.requestURI.path.substringAfterLast('/')
        when {
            what == "GET /hello" -> say(200, """{"pc":"MY-PC"}""")
            what == "POST /sending" -> {
                if (old) return say(404, "")
                val files = JSONObject(one.requestBody.readBytes().decodeToString()).getJSONArray("files")
                val needs = (0 until files.length()).sumOf { files.getJSONObject(it).getLong("size") }
                if (needs > room) return say(507, """{"free":$room,"needs":$needs}""")
                val ids = (0 until files.length()).map { "file${here.size}".also { new -> here[new] = ByteArrayOutputStream() } }
                say(200, """{"ids":[${ids.joinToString(",") { "\"$it\"" }}]}""")
            }
            what.startsWith("PUT /send?") -> say(200, """{"id":"small${one.requestBody.readBytes().size}"}""")
            what == "POST /swipe" -> say(200, """{"paste":true}""")
            id !in here -> say(404, "")
            what.startsWith("GET /send/") -> say(200, """{"have":${here[id]!!.size()},"done":${id in done}}""")
            else -> {
                val from = one.requestURI.query.substringAfter("from=").toInt()
                val now = here[id]!!
                val cut = cuts.removeFirstOrNull()
                val got = try { one.requestBody.let { if (cut == null) it.readBytes() else it.readNBytes(cut) } } catch (_: IOException) { return one.close() }
                val before = now.toByteArray()
                val again = before.size - from
                if (again < 0 || !before.copyOfRange(from, before.size).contentEquals(got.copyOf(minOf(again, got.size)))) {
                    now.reset()
                    return say(409, "")
                }
                now.write(got, again, got.size - again)
                if (cut != null) return one.close()
                done += id
                say(200, """{"id":"$id"}""")
            }
        }
    }

    private val pc get() = Pc("127.0.0.1", server.address.port, PcKeys.mine.pin, "phone-1", "k".repeat(43))
    private fun way(to: Pc) = Way(to) { it.openConnection() as HttpURLConnection }
    private val film = Chosen.from("A long film. ".repeat(120_000))
    private val other = Chosen.from("Another one. ".repeat(20_000))
    private val said = mutableListOf<Pair<Long, Boolean>>()
    private fun courier(link: Link = Link(pc, way(pc).open), patience: Long = 60_000, find: (Boolean) -> Way? = { way(pc) }, open: (Chosen) -> InputStream? = { it.open(Nobody) }) =
        Courier(link, find, open, patience, longArrayOf(10)) { have, waits -> synchronized(said) { said += have to waits } }

    @Test fun `goes on where it was cut, however often`() {
        cuts += listOf(400_000, 300_000, 1)
        assertEquals(pc.copy(name = "MY-PC") to true, courier().bring(listOf(film, other)))
        assertEquals("A long film. ".repeat(120_000), here["file0"].toString())
        assertEquals("Another one. ".repeat(20_000), here["file1"].toString())
        // Never from the beginning again, and the other one only once.
        assertEquals(listOf("PUT /send/file0?from=0", "PUT /send/file0?from=${400_000 - AGAIN}", "PUT /send/file0?from=${700_000 - 2 * AGAIN}"), heard.filter { "PUT" in it }.take(3))
        assertEquals(1, heard.count { "PUT /send/file1" in it })
        assertEquals(film.size + other.size, said.last().first)
        assertTrue(said.any { it.second })
        assertTrue(said.none { it.first > film.size + other.size })
    }

    @Test fun `looks for a PC that has moved in the middle of it`() {
        val before = Pc("127.0.0.1", 1, pc.pin, pc.phone, pc.key)
        cuts += 400_000
        var looked = 0
        // The first line is cut, and then the PC is nowhere for a while.
        courier(find = { looking -> if (looking) { looked++; way(pc) } else way(before) }).bring(listOf(film))
        assertEquals(1, looked)
        assertEquals(film.size.toInt(), here["file0"]!!.size())
    }

    @Test fun `goes on over the new Wi-Fi even if the router swallows the search`() {
        cuts += 400_000
        var wifi = 1
        var asked = 0
        // Android gives a Wi-Fi that comes back a new number, and nothing gets through by the old one any more.
        fun over(number: Int) = Way(pc) { if (number != wifi) throw IOException("That network is gone") else it.openConnection() as HttpURLConnection }
        // Right after the break the old one still seems to be there.
        courier(Link(pc, over(1).open), patience = 2_000, find = { looking -> if (looking) null else over(wifi).also { if (asked++ == 0) wifi = 2 } }).bring(listOf(film))
        assertEquals("A long film. ".repeat(120_000), here["file0"].toString())
    }

    @Test fun `goes on after a stop too`() {
        cuts += 400_000
        val link = Link(pc, way(pc).open)
        assertThrows(IOException::class.java) { courier(link, find = { link.stop(); null }).bring(listOf(film)) }
        assertEquals("file0", film.id)
        courier().bring(listOf(film))
        assertEquals("A long film. ".repeat(120_000), here["file0"].toString())
        assertEquals(1, heard.count { it == "POST /sending" })
    }

    @Test fun `begins again when the PC has forgotten it`() {
        film.id = "gone"
        courier().bring(listOf(film))
        assertEquals("file0", film.id)
    }

    @Test fun `begins again when it is not the same any more`() {
        here["file0"] = ByteArrayOutputStream().apply { write(ByteArray(300_000)) }
        film.id = "file0"
        courier().bring(listOf(film))
        assertEquals("A long film. ".repeat(120_000), here["file0"].toString())
    }

    @Test fun `hears that there is no room before the first byte`() {
        room = 1000
        val no = assertThrows(Refused::class.java) { courier().bring(listOf(film)) }
        assertEquals(507, no.status)
        assertEquals(film.size, no.said!!.getLong("needs"))
        assertEquals(1000, no.said!!.getLong("free"))
        assertNull(heard.find { "PUT" in it })
    }

    @Test fun `gives up when nothing new gets there`() {
        cuts += List(500) { 100_000 }
        val began = System.nanoTime()
        // Each time a little more is sent than is there already, but never more than the same again.
        here["file0"] = ByteArrayOutputStream().apply { write(film.open(Nobody)!!.readNBytes(400_000)) }
        film.id = "file0"
        cuts.replaceAll { AGAIN.toInt() }
        assertThrows(IOException::class.java) { courier(patience = 400).bring(listOf(film)) }
        assertTrue((System.nanoTime() - began) / 1_000_000 in 400..10_000)
    }

    @Test fun `does not blame the Wi-Fi for a file that cannot be read`() {
        // It reads half of it. That must not look like a whole one to the PC.
        val broken = object : InputStream() {
            var left = 300_000
            override fun read() = if (left-- > 0) 7 else throw IOException("The card is out")
        }
        assertEquals("Copied text.txt", assertThrows(Unreadable::class.java) { courier { broken }.bring(listOf(film)) }.name)
        assertEquals("Copied text.txt", assertThrows(Unreadable::class.java) { courier { null }.bring(listOf(film)) }.name)
        Thread.sleep(200)
        assertEquals(emptySet<String>(), synchronized(this) { done.toSet() })
    }

    @Test fun `still sends to a Hanmos from before`() {
        old = true
        courier().bring(listOf(film))
        assertEquals("small${film.size}", film.id)
    }

    @Test fun `is cut when it is stuck, and not stopped by that`() {
        val link = Link(pc, way(pc).open)
        var first = true
        // The Wi-Fi is gone, and the line does not know it yet.
        val slow = object : ByteArrayInputStream(film.open(Nobody)!!.readBytes()) {
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (first && pos > 200_000) {
                    first = false
                    thread { Thread.sleep(50); link.cut() }
                    Thread.sleep(400)
                }
                return super.read(b, off, len)
            }
        }
        courier(link) { slow.apply { reset() } }.bring(listOf(film))
        assertEquals("A long film. ".repeat(120_000), here["file0"].toString())
    }

    @Test fun `jumps over what comes from a cloud, too`() {
        val slow = object : InputStream() {
            var at = 0
            override fun read() = if (at < 10) at++ else -1
            override fun skip(n: Long) = 0L
        }
        slow.jump(4)
        assertEquals(4, slow.read())
        slow.jump(100)
        assertEquals(-1, slow.read())
    }
}
