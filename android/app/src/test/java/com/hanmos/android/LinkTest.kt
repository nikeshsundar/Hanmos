package com.hanmos.android

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The app's half of the talk. The other half is in tests/line.test.ts. */
class LinkTest {
    private val key = "k".repeat(43)
    private lateinit var server: HttpsServer
    private val heard = mutableListOf<String>()
    private var got = ByteArray(0)
    private var answer = 200 to "{}"
    /** What the PC says to one path only. */
    private val also = mutableMapOf<String, (JSONObject) -> String>()

    @Before fun open() {
        server = HttpsServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.httpsConfigurator = HttpsConfigurator(SSLContext.getInstance("TLS").apply { init(PcKeys.mine.managers, null, null) })
        server.executor = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
        server.createContext("/") { one: HttpExchange ->
            got = one.requestBody.readBytes()
            heard += "${one.requestMethod} ${one.requestURI} ${one.requestHeaders.getFirst("Authorization")}"
            val (status, text) = also[one.requestURI.toString()]?.let { 200 to it(JSONObject(got.decodeToString())) } ?: answer
            val bytes = text.toByteArray()
            one.sendResponseHeaders(status, bytes.size.toLong())
            one.responseBody.use { it.write(bytes) }
        }
        server.start()
    }
    @After fun close() = server.stop(0)

    private val pc get() = Pc("127.0.0.1", server.address.port, PcKeys.mine.pin, "phone-1", key)
    private fun link(to: Pc = pc) = Link(to) { it.openConnection() as HttpURLConnection }

    @Test fun `shows the key and hears the name`() {
        answer = 200 to """{"pc":"MY-PC"}"""
        assertEquals(pc.copy(name = "MY-PC"), link().hello())
        assertEquals(listOf("GET /hello Hanmos phone-1.$key"), heard)
    }

    @Test fun `says nothing at all to another PC`() {
        val why = assertThrows(IOException::class.java) { link(pc.copy(pin = PcKeys.other.pin)).hello() }
        assertTrue(generateSequence<Throwable>(why) { it.cause }.any { it is Stranger })
        assertEquals(emptyList<String>(), heard)
    }

    @Test fun `sends every byte, and names in any alphabet`() {
        answer = 200 to """{"id":"one"}"""
        val bytes = ByteArray(300_000) { it.toByte() }
        var last = 0L
        assertEquals("one", link().send("பொங்கல் & 1+1.jpg", bytes.inputStream()) { last = it })
        assertEquals(300_000L, last)
        assertTrue(got.contentEquals(bytes))
        assertEquals("PUT /send?name=%E0%AE%AA%E0%AF%8A%E0%AE%99%E0%AF%8D%E0%AE%95%E0%AE%B2%E0%AF%8D%20%26%201%2B1.jpg Hanmos phone-1.$key", heard.single())
    }

    @Test fun `sends a text as one, and hears whether it can be pasted`() {
        answer = 200 to """{"id":"one"}"""
        assertEquals("one", link().send("Link", "https://example.com".byteInputStream(), text = true) {})
        assertEquals("https://example.com", got.decodeToString())
        assertEquals("PUT /send?name=Link&text Hanmos phone-1.$key", heard.single())
        assertFalse(link().swipe(listOf("one")))
        answer = 200 to """{"paste":true}"""
        assertTrue(link().swipe(listOf("one")))
    }

    private fun willLetIn(promised: String, said: String = promised): () -> Int {
        var phone = ""
        also["/link"] = { """{"id":"abc","promise":"${promiseOf(promised)}"}""" }
        also["/link/abc"] = { phone = it.getString("nonce"); """{"nonce":"$said"}""" }
        return { numberOf(PcKeys.mine.pin, phone, said) }
    }

    @Test fun `is let in after a yes`() {
        val atThePc = willLetIn("b".repeat(43))
        val link = link(Pc("127.0.0.1", server.address.port, ""))
        val knock = link.knock("Pixel 8 \uD83D\uDC4B")
        assertEquals(atThePc(), knock.number)
        assertEquals(listOf("POST /link null", "POST /link/abc null"), heard)
        also.clear()
        answer = 200 to "{}"
        thread { Thread.sleep(150); answer = 200 to """{"phone":"phone-1","key":"$key","pc":"MY-PC"}""" }
        // From now on it knows that PC by its certificate.
        assertEquals(pc.copy(name = "MY-PC"), link.waitFor(knock))
        assertEquals("GET /link/abc null", heard.last())
    }

    @Test fun `does not go on with one that changes its half`() {
        willLetIn("b".repeat(43), "c".repeat(43))
        assertThrows(Broken::class.java) { link(Pc("127.0.0.1", server.address.port, "")).knock("Pixel 8") }
    }

    @Test fun `is not let in after a no, or by something that is no key`() {
        answer = 403 to "No"
        assertEquals(403, assertThrows(Refused::class.java) { link().waitFor(Knock("abc", 47)) }.status)
        answer = 200 to """{"key":"a b\nc","pc":"MY-PC"}"""
        val link = link()
        thread { Thread.sleep(150); link.stop(); answer = 410 to "" }
        assertThrows(IOException::class.java) { link.waitFor(Knock("abc", 47)) }
    }

    @Test fun `tells a no from a silence`() {
        answer = 401 to "Scan the code on your PC"
        assertEquals(401, assertThrows(Refused::class.java) { link().hello() }.status)
        server.stop(0)
        assertTrue(assertThrows(IOException::class.java) { link().hello() } !is Refused)
    }

    @Test fun `can be stopped halfway`() {
        val link = link()
        val endless = object : InputStream() {
            override fun read() = 7
            override fun read(b: ByteArray, off: Int, len: Int): Int = len.also { Thread.sleep(5) }
        }
        thread { Thread.sleep(150); link.stop() }
        assertThrows(IOException::class.java) { link.send("film.mp4", endless) {} }
        assertTrue(link.stopped)
        assertThrows(IOException::class.java) { link.swipe(listOf("one")) }
    }
}
