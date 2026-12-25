package com.hanmos.android

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The app's half of the talk. The other half is in tests/link.test.ts. */
class LinkTest {
    private val key = "abcdefghijklmnopqrstuvwx"
    private lateinit var server: HttpServer
    private val heard = mutableListOf<String>()
    private var got = ByteArray(0)
    private var answer = 200 to "{}"

    @Before fun open() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
        server.createContext("/") { one: HttpExchange ->
            got = one.requestBody.readBytes()
            heard += "${one.requestMethod} ${one.requestURI} ${one.requestHeaders.getFirst("Cookie")}"
            val bytes = answer.second.toByteArray()
            one.sendResponseHeaders(answer.first, bytes.size.toLong())
            one.responseBody.use { it.write(bytes) }
        }
        server.start()
    }
    @After fun close() = server.stop(0)

    private fun link() = Link(Pc("127.0.0.1:${server.address.port}", key)) { it.openConnection() as HttpURLConnection }

    @Test fun `shows the key and hears the name`() {
        answer = 200 to """{"pc":"MY-PC"}"""
        assertEquals("MY-PC", link().pair().name)
        assertEquals(listOf("POST /pair hanmos=$key"), heard)
        assertEquals(key, JSONObject(got.decodeToString()).getString("key"))
        assertTrue(JSONObject(got.decodeToString()).getBoolean("app"))
    }

    @Test fun `notices a PC from before there was an app`() {
        assertThrows(TooOld::class.java) { link().pair() }
    }

    @Test fun `sends every byte, and names in any alphabet`() {
        answer = 200 to """{"id":"one"}"""
        val bytes = ByteArray(300_000) { it.toByte() }
        var last = 0L
        assertEquals("one", link().send("பொங்கல் & 1+1.jpg", bytes.inputStream()) { last = it })
        assertEquals(300_000L, last)
        assertTrue(got.contentEquals(bytes))
        assertEquals("PUT /send?name=%E0%AE%AA%E0%AF%8A%E0%AE%99%E0%AF%8D%E0%AE%95%E0%AE%B2%E0%AF%8D%20%26%201%2B1.jpg hanmos=$key", heard.single())
    }

    @Test fun `sends a text as one, and hears whether it can be pasted`() {
        answer = 200 to """{"id":"one"}"""
        assertEquals("one", link().send("Link", "https://example.com".byteInputStream(), text = true) {})
        assertEquals("https://example.com", got.decodeToString())
        // The PC from before looks at the name.
        assertEquals("PUT /send?name=Link.txt&text hanmos=$key", heard.single())
        assertFalse(link().swipe(listOf("one")))
        answer = 200 to """{"paste":true}"""
        assertTrue(link().swipe(listOf("one")))
    }

    @Test fun `is let in after a yes`() {
        answer = 200 to """{"id":"abc","number":47}"""
        val link = Link(Pc("127.0.0.1:${server.address.port}", "")) { it.openConnection() as HttpURLConnection }
        val knock = link.knock("Pixel 8 \uD83D\uDC4B")
        assertEquals(47, knock.number)
        assertEquals("Pixel 8 \uD83D\uDC4B", JSONObject(got.decodeToString()).getString("name"))
        answer = 200 to "{}"
        thread { Thread.sleep(150); answer = 200 to """{"key":"$key","pc":"MY-PC"}""" }
        assertEquals(Pc("127.0.0.1:${server.address.port}", key, "MY-PC"), link.waitFor(knock))
        assertEquals("GET /knock/abc hanmos=", heard.last())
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
