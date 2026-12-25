package com.hanmos.android

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyTest {
    private val key = "the-key-in-the-qr-code-1"
    private val ask = "abcdefghijklmnopqrst"
    /** The same as in tests/connect.test.ts. */
    private val proof = "RmISp_CtWHit5CMqwf1cgwUNfITeY-lnQ2rWKLOuyYI"
    private fun answer(change: JSONObject.() -> Unit = {}) =
        JSONObject().put("hanmos", 1).put("id", "a1").put("pc", "MY-PC").put("port", 4747).put("ask", ask).put("proof", proof).apply(change).toString()

    @Test fun `hears a PC, and knows its own`() {
        assertEquals(Found("a1", "MY-PC", "192.168.1.20:4747", mine = true), heardFrom(answer(), "192.168.1.20", ask, key))
        assertEquals(Found("a1", "MY-PC", "192.168.1.20:4747", mine = false), heardFrom(answer(), "192.168.1.20", ask))
    }

    @Test fun `is not fooled by one that only says so`() {
        assertFalse(heardFrom(answer(), "192.168.1.66", ask, key)!!.mine)
        assertFalse(heardFrom(answer { put("port", 80) }, "192.168.1.20", ask, key)!!.mine)
        assertFalse(heardFrom(answer { remove("proof") }, "192.168.1.20", ask, key)!!.mine)
        assertFalse(heardFrom(answer(), "192.168.1.20", ask, "another-key-another-key1")!!.mine)
    }

    @Test fun `does not listen to anything else`() {
        for (said in listOf("", "hello", "[]", "{}", answer { put("hanmos", 2) }, answer { put("ask", "from yesterday") }, answer { put("port", 0) }, answer { put("port", 70000) })) {
            assertNull(said, heardFrom(said, "192.168.1.20", ask, key))
        }
        assertEquals("192.168.1.20", heardFrom(answer { put("pc", " \n ") }, "192.168.1.20", ask)!!.name)
        assertEquals("ab", heardFrom(answer { put("pc", "a\nb") }, "192.168.1.20", ask)!!.name)
    }

    @Test fun `calls until somebody answers`() {
        DatagramSocket(0, InetAddress.getLoopbackAddress()).use { pc ->
            thread(isDaemon = true) {
                for (time in 1..2) {
                    val room = DatagramPacket(ByteArray(1024), 1024)
                    pc.receive(room)
                    // The first call gets lost.
                    if (time == 1) continue
                    val called = JSONObject(String(room.data, 0, room.length))
                    val back = answer { put("ask", called.getString("ask")) }.toByteArray()
                    pc.send(DatagramPacket(back, back.size, room.socketAddress))
                }
            }
            val heard = mutableListOf<Found>()
            lateinit var search: Search
            search = Search({ listOf(Road(InetAddress.getLoopbackAddress())) }, port = pc.localPort) { heard += it; search.stop() }
            search.run(5000)
            assertEquals(listOf("MY-PC"), heard.map { it.name })
        }
    }

    @Test fun `gives up in time, and at once when told to`() {
        fun took(does: () -> Unit) = System.nanoTime().let { does(); (System.nanoTime() - it) / 1_000_000 }
        assertTrue(took { Search({ emptyList() }) {}.run(300) } in 290..1500)
        assertTrue(took { Search({ listOf(Road(InetAddress.getLoopbackAddress())) }) {}.run(60_000) { false } } < 500)
    }
}
