package com.hanmos.android

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** Where a PC is, and how to get there. */
class Way(val pc: Pc, val open: (URL) -> HttpURLConnection)

/**
 * Brings files to the PC, however long that takes. A film of ten gigabytes is on
 * its way for ten minutes or an hour, and the Wi-Fi seldom holds that long. What
 * has arrived stays there, and it goes on from that.
 *
 * It waits all the time, so it needs a thread of its own. [find] answers the way
 * to the PC as it is now, and if told to looks around for it first. [says] hears
 * how much is there, and whether the line is broken just now.
 */
class Courier(
    private val link: Link,
    private val find: (looking: Boolean) -> Way?,
    private val open: (Chosen) -> InputStream?,
    private val patience: Long = PATIENCE_MS,
    private val pauses: LongArray = PAUSES,
    private val says: (have: Long, waits: Boolean) -> Unit
) {
    private var have = 0L
    /** When there was last something new on the PC. */
    private var movedAt = 0L

    /** Answers the PC, and whether Ctrl+V pastes them there. They keep what the PC calls them, for the next time if this one fails. */
    fun bring(all: List<Chosen>): Pair<Pc, Boolean> {
        val pc = greet()
        movedAt = now()
        var tries = 0
        while (true) {
            try {
                have = 0
                register(all)
                for (one in all) {
                    carry(one)
                    have += maxOf(one.size, 0)
                    says(have, false)
                }
                // A file that has landed is not saved twice if this has to be asked twice.
                return pc to steadily { link.swipe(all.map { it.id!! }) }
            } catch (no: Refused) {
                // The PC was started again, or has thrown them away after an hour.
                if (no.status != 404 || ++tries > 2) throw no
                all.forEach { it.id = null }
            }
        }
    }

    /** If nobody is there at all, it is better to say so at once. */
    private fun greet(): Pc = try {
        link.hello()
    } catch (why: IOException) {
        // Also if it was a no: another PC may live at that address now.
        val way = (if (link.stopped) null else find(true)) ?: throw why
        link.moveTo(way.pc, way.open)
        link.hello()
    }

    private fun register(all: List<Chosen>) {
        val files = all.filter { it.id == null && !it.isText }
        if (files.isEmpty()) return
        try {
            files.zip(steadily { link.expect(files.map { it.name to it.size }) }).forEach { (one, id) -> one.id = id }
        } catch (no: Refused) {
            // A Hanmos from before this was possible. Small files still get there, see [carry].
            if (no.status != 404) throw no
        }
    }

    private fun carry(one: Chosen) {
        val id = one.id
        if (id == null) {
            one.id = steadily { read(one) { link.send(one.name, it, one.isText) { sent -> moved(sent) } } }
            return
        }
        steadily {
            val there = link.soFar(id)
            if (there != null) {
                moved(there)
                val at = maxOf(there - AGAIN, 0)
                read(one) {
                    it.jump(at)
                    link.goOn(id, at, it, ::moved)
                }
            }
        }
    }

    private fun <T> read(one: Chosen, does: (InputStream) -> T): T {
        val from = open(one) ?: throw Unreadable(one.name)
        return try { from.use(does) } catch (why: Unreadable) { throw Unreadable(one.name, why) }
    }

    private var most = 0L
    private fun moved(sent: Long) {
        // Only what was not there before. Otherwise a file that breaks off at the same place every time would go on for ever.
        if (have + sent > most) {
            most = have + sent
            movedAt = now()
        }
        says(have + sent, false)
    }

    /** Again and again, until it works or nobody can hope any more. */
    private fun <T> steadily(does: () -> T): T {
        var lost = 0
        while (true) {
            try {
                return does()
            } catch (why: IOException) {
                // 409: what is there is not the beginning of this file. The PC has thrown it away.
                if (link.stopped || (why is Refused && why.status != 409) || now() - movedAt > patience) throw why
            }
            says(-1, true)
            var left = pauses[minOf(lost, pauses.size - 1)]
            while (left > 0 && !link.stopped) {
                Thread.sleep(minOf(left, 200))
                left -= 200
            }
            if (link.stopped) throw IOException("Stopped")
            // It is on another network by now, or has been given another address there. Some routers swallow the search.
            // Then it is most likely where it was, but the way there has to be a new one: what led over the old Wi-Fi leads nowhere.
            val way = (if (++lost >= 2) find(true) else null) ?: find(false)
            way?.let { link.moveTo(it.pc, it.open) }
        }
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        /** Long enough to put out the rubbish and come back. The PC keeps what it has for an hour. */
        const val PATIENCE_MS = 20 * 60_000L
        val PAUSES = longArrayOf(500, 1_000, 3_000, 5_000, 10_000)
    }
}
