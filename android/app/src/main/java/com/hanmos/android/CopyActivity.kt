package com.hanmos.android

import android.app.Activity
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import java.io.IOException
import kotlin.concurrent.thread

/** What is on this phone's clipboard: files, or else a text. Only the app in front may look. */
class Copied(val uris: List<Uri>, val text: String?) {
    companion object {
        fun here(context: Context): Copied? {
            val clip = context.getSystemService(ClipboardManager::class.java).primaryClip ?: return null
            val all = (0 until clip.itemCount).map(clip::getItemAt)
            val uris = all.mapNotNull { it.uri }.filter { it.scheme == ContentResolver.SCHEME_CONTENT }
            val text = all.firstNotNullOfOrNull { one -> (one.text ?: one.uri?.toString())?.toString()?.takeIf { it.isNotBlank() } }
            return if (uris.isEmpty() && text == null) null else Copied(uris, if (uris.isEmpty()) text else null)
        }
    }
}

/**
 * Puts what was copied here onto the PC's clipboard, and is gone again. Nobody
 * sees it. It has to be there for a moment because Android lets nobody but the
 * app in front read the clipboard.
 *
 * It opens from the notification, from the quick settings, and from the menu
 * that comes up when some text is selected.
 */
class CopyActivity : Activity() {
    private var done = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (intent.action != Intent.ACTION_PROCESS_TEXT) return
        done = true
        val text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
        send(if (text.isNullOrBlank()) null else Copied(emptyList(), text))
    }

    override fun onWindowFocusChanged(has: Boolean) {
        super.onWindowFocusChanged(has)
        if (!has || done) return
        done = true
        send(Copied.here(this))
    }

    private fun send(what: Copied?) {
        val app = applicationContext
        val pc = Kept(app).pc
        if (what == null || pc == null) {
            Toast.makeText(app, if (pc == null) R.string.copy_nobody else R.string.nothing_copied, Toast.LENGTH_LONG).show()
            if (pc == null) startActivity(Intent(this, MainActivity::class.java))
            return finish()
        }
        val files = what.uris.take(MOST).mapNotNull { Chosen.from(it, contentResolver) }
        val all = if (what.text != null) listOf(Chosen.from(what.text)) else files
        if (all.isEmpty()) {
            Toast.makeText(app, R.string.nothing_copied, Toast.LENGTH_LONG).show()
            return finish()
        }
        if (all.none { it.isText }) Toast.makeText(app, R.string.copy_on_its_way, Toast.LENGTH_SHORT).show()
        thread {
            val text = try {
                if (upload(app, pc, all)) app.getString(R.string.copy_done, pc.name) else app.getString(R.string.sent_title)
            } catch (why: Refused) {
                app.getString(if (why.status == 401) R.string.scan_forgotten else R.string.full_lead)
            } catch (_: IOException) {
                app.getString(R.string.copy_lost)
            }
            Handler(Looper.getMainLooper()).post {
                Toast.makeText(app, text, Toast.LENGTH_LONG).show()
                finish()
            }
        }
        // Nobody can touch what is under it while it is there. But without the
        // other part of the app at work, Android may stop this one as soon as it is gone.
        if (LinkService.now != LinkService.State.OFF) finish()
    }

    private fun upload(app: Context, pc: Pc, all: List<Chosen>): Boolean {
        val link = Link(pc, wayTo(pc.host, app))
        try {
            link.hello()
        } catch (why: IOException) {
            if (why is Refused) throw why
            val there = findAgain(pc, app) { true } ?: throw why
            Kept(app).update(there)
            link.moveTo(there, wayTo(there.host, app))
        }
        return link.swipe(all.mapNotNull { one -> one.open(app.contentResolver)?.use { link.send(one.name, it, one.isText) {} } })
    }
}
