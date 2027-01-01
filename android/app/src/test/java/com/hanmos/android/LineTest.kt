package com.hanmos.android

import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LineTest {
    @Test fun `counts as the PC does`() {
        // The same as in tests/line.test.ts.
        assertEquals(1292, numberOf("p".repeat(43), "a".repeat(43), "b".repeat(43)))
        assertEquals("uGW-GrPAtYxYbV4980dnoL9ChDB31OOG8XOENbLgKEg", promiseOf("b".repeat(43)))
    }

    @Test fun `always shows four digits, and another number to somebody in between`() {
        val numbers = List(2000) { numberOf("p".repeat(43), newNonce(), newNonce()) }
        assertTrue(numbers.all { it in 1000..9999 })
        assertTrue(numbers.toSet().size > 1500)
        val (phone, pc) = newNonce() to newNonce()
        assertNotEquals(numberOf(PcKeys.mine.pin, phone, pc), numberOf(PcKeys.other.pin, phone, pc))
    }

    private fun pc(keys: PcKeys, does: (SSLServerSocket) -> Unit) =
        (SSLContext.getInstance("TLS").apply { init(keys.managers, null, null) }.serverSocketFactory.createServerSocket(0) as SSLServerSocket).use { door ->
            thread(isDaemon = true) { while (true) runCatching { door.accept().use { it.getInputStream().read(); it.getOutputStream().write(7) } }.onFailure { if (door.isClosed) return@thread } }
            does(door)
        }

    @Test fun `holds on to the first PC it sees`() = pc(PcKeys.mine) { mine ->
        pc(PcKeys.other) { other ->
            val guard = Pinned()
            guard.call("127.0.0.1", mine.localPort, null) {}.use { line -> line.outputStream.write(1); assertEquals(7, line.inputStream.read()) }
            assertEquals(PcKeys.mine.pin, guard.pin)
            val tried = CopyOnWriteArrayList<java.net.Socket>()
            assertThrows(javax.net.ssl.SSLException::class.java) { guard.call("127.0.0.1", other.localPort, null) { tried += it } }
            // And does not leave the door open behind it.
            assertTrue(tried.single().isClosed)
            guard.call("127.0.0.1", mine.localPort, null) {}.close()
        }
    }

    @Test fun `is the same one for the same PC only`() {
        val a = Pinned.to("a".repeat(43))
        assertTrue(a === Pinned.to("a".repeat(43)))
        assertTrue(a !== Pinned.to("b".repeat(43)))
        // Not known yet: then every time somebody new.
        assertTrue(Pinned.to("") !== Pinned.to(""))
    }
}
