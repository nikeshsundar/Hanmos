package com.hanmos.android

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyTest {
    private val ask = "abcdefghijklmnopqrst"
    private val pin = "p".repeat(43)
    private fun answer(change: JSONObject.() -> Unit = {}) =
        JSONObject().put("hanmos", 1).put("id", "a1").put("pc", "MY-PC").put("port", 4747).put("line", 4748).put("pin", pin).put("ask", ask).apply(change).toString()

    @Test fun `hears a PC`() {
        assertEquals(Found("a1", "MY-PC", "192.168.1.20", 4748, pin), heardFrom(answer(), "192.168.1.20", ask))
    }

    @Test fun `knows one that is too old to have a line`() {
        for (old in listOf(answer { remove("line"); remove("pin") }, answer { put("line", 0) }, answer { put("line", 70000) })) assertEquals(0, heardFrom(old, "192.168.1.20", ask)!!.line)
    }

    @Test fun `does not listen to anything else`() {
        for (said in listOf("", "hello", "[]", "{}", answer { put("hanmos", 2) }, answer { put("ask", "from yesterday") })) {
            assertNull(said, heardFrom(said, "192.168.1.20", ask))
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
