package com.hanmos.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.MediaStore
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.client.android.Intents
import com.journeyapps.barcodescanner.CaptureActivity
import kotlin.concurrent.thread

/**
 * The one screen there is. Scan the code once, choose something, share it here
 * from another app or copy it there, and swipe it up: it lands in Downloads on
 * the PC, and Ctrl+V pastes it.
 */
class MainActivity : Activity() {
    private lateinit var table: TableView
    private lateinit var title: TextView
    private lateinit var lead: TextView
    private lateinit var pcName: TextView
    private lateinit var first: Button
    private lateinit var second: Button
    private lateinit var third: Button

    private var pc: Pc? = null
    private var chosen: List<Chosen> = emptyList()
    /** Said above the files that lie there, when there were more than fit. */
    private var words = ""
    /** What is being sent now, if anything. */
    private var job: Link? = null
    /** Shared from another app before there was a PC, or while something else was on its way. */
    private var waiting: List<Uri> = emptyList()
    private var waitingText: String? = null
    /** It is being looked at, and will lie on the table in a moment. */
    private var coming = false
    /** Came from another app's share button, so that is where "Done" goes. */
    private var shared = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(R.layout.main)
        table = findViewById(R.id.table)
        title = findViewById(R.id.title)
        lead = findViewById(R.id.lead)
        pcName = findViewById(R.id.pc)
        first = findViewById(R.id.first)
        second = findViewById(R.id.second)
        third = findViewById(R.id.third)
        makeRoom()
        table.onSwiped = ::send
        table.onArmed = ::armed
        table.header = findViewById(R.id.header)
        table.onPlaceTouched = { if (pc == null) scan() else choosePhotos() }
        pcName.setOnClickListener { scan() }

        // Not when something was shared: that is wanted on the table, and at once.
        if (state == null && intent.action == Intent.ACTION_MAIN) open()
        pc = remembered()
        ready()
        // Opened again from the list of recent apps, it still carries what was shared the last time.
        if (state == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) take(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onDestroy() {
        job?.stop()
        super.onDestroy()
    }

    /** Goes on from what Android shows while an app is loading, if it is new enough to show anything. */
    private fun open() {
        val shown = Build.VERSION.SDK_INT >= 31
        if (shown) splashScreen.setOnExitAnimationListener {
            it.remove()
            table.go()
        }
        late = 400
        findViewById<View>(R.id.name).run {
            alpha = 0f
            animate().alpha(1f).setStartDelay(late + 200).setDuration(300)
        }
        table.open(findViewById(R.id.mark), shown)
    }

    /** Clear of the camera hole and the bars, and tells the table how much is left over. */
    private fun makeRoom() {
        val page = findViewById<View>(R.id.page)
        val side = page.paddingLeft
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            page.setOnApplyWindowInsetsListener { _, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                page.setPadding(side + bars.left, bars.top, side + bars.right, bars.bottom)
                insets
            }
        }
        val room = findViewById<View>(R.id.room)
        page.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> table.setRoom(room.top.toFloat(), room.bottom.toFloat()) }
    }

    // ---- What it says ------------------------------------------------------------------

    private class Press(val text: Int, val does: () -> Unit)

    private fun show(heading: Int, text: CharSequence, one: Press? = null, two: Press? = null, three: Press? = null) {
        title.setText(heading)
        lead.text = text
        for ((button, press) in listOf(first to one, second to two, third to three)) {
            button.visibility = if (press == null) View.GONE else View.VISIBLE
            if (press != null) button.setText(press.text)
            button.setOnClickListener { press?.does?.invoke() }
        }
        val busy = heading == R.string.sending_title
        // A phone that goes to sleep takes its Wi-Fi with it.
        window.run { if (busy) addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        val name = pc?.name.orEmpty()
        pcName.text = name
        pcName.contentDescription = getString(R.string.pc_button, name)
        pcName.visibility = if (name.isEmpty()) View.INVISIBLE else View.VISIBLE
        pcName.isEnabled = !busy
        arrive()
    }

    /** What it says is there at once, for whoever listens to it. To the eye it comes up line by line. */
    private fun arrive() {
        val rise = 22 * resources.displayMetrics.density
        for ((i, one) in listOf(title, lead, findViewById<View>(R.id.presses)).withIndex()) {
            one.animate().cancel()
            one.alpha = 0f
            one.translationY = rise
            one.animate().alpha(1f).translationY(0f).setStartDelay(late + i * 50L).setDuration(340).setInterpolator(DecelerateInterpolator(2.2f))
        }
        late = 0
    }
    private var late = 0L

    /** Far enough up. What it said before comes back if the finger does. */
    private fun armed(yes: Boolean) {
        if (yes) said = title.text
        title.text = if (yes) getString(R.string.armed_title) else said
    }
    private var said: CharSequence = ""

    private fun askToScan(why: Int = R.string.scan_lead) {
        table.scan()
        show(R.string.scan_title, getString(why), Press(R.string.scan_button, ::scan))
    }

    /** Nothing chosen yet. */
    private fun ready() {
        chosen = emptyList()
        if (pc == null) return askToScan()
        table.place()
        show(R.string.ready_title, getString(R.string.ready_lead), Press(R.string.photos_button, ::choosePhotos), Press(R.string.files_button, ::chooseFiles), Press(R.string.paste_button) { paste(asked = true) })
    }

    /** The swipe is what to do here, so the button is the quiet one. */
    private fun lying() = show(R.string.lying_title, words, two = Press(R.string.cancel_button, ::cancel))

    private fun cancel() = if (shared) finish() else ready()

    private fun describe(all: List<Chosen>): String =
        shortName(all.first().name).let { if (all.size == 1) it else getString(R.string.and_more, it, all.size - 1) }

    // ---- The PC ------------------------------------------------------------------------

    private val kept get() = getSharedPreferences("pc", Context.MODE_PRIVATE)

    private fun remembered(): Pc? {
        val address = kept.getString("address", null) ?: return null
        val key = kept.getString("key", null) ?: return null
        return Pc(address, key, kept.getString("name", null).orEmpty())
    }

    private fun remember(one: Pc?) {
        pc = one
        kept.edit().clear().apply { if (one != null) putString("address", one.address).putString("key", one.key).putString("name", one.name) }.apply()
    }

    /** Not with the library's own helper: that one needs yet another library just to be loaded. */
    @Suppress("DEPRECATION")
    private fun scan() {
        val scanner = Intent(this, CaptureActivity::class.java)
            .setAction(Intents.Scan.ACTION)
            .putExtra(Intents.Scan.FORMATS, "QR_CODE")
            .putExtra(Intents.Scan.PROMPT_MESSAGE, getString(R.string.scan_prompt))
            .putExtra(Intents.Scan.BEEP_ENABLED, false)
        startActivityForResult(scanner, SCAN)
    }

    private fun scanned(code: String) {
        val found = Pc.from(code) ?: return askToScan(R.string.scan_other)
        table.search()
        show(R.string.joining_title, "")
        thread {
            val answer = runCatching { Link(found, wayTo(found.host, this)).pair() }
            runOnUiThread {
                answer.onSuccess {
                    remember(it)
                    // What was shared, or was lying there when the PC had moved, is still wanted.
                    when {
                        waiting.isNotEmpty() || waitingText != null -> takeWaiting()
                        chosen.isNotEmpty() -> layAgain()
                        else -> ready()
                    }
                }.onFailure {
                    askToScan(when (it) {
                        is Refused -> R.string.scan_forgotten
                        is TooOld -> R.string.scan_old
                        else -> R.string.scan_lost
                    })
                }
            }
        }
    }

    // ---- Choosing ------------------------------------------------------------------------

    private fun choosePhotos() {
        val pick = if (Build.VERSION.SDK_INT >= 33) Intent(MediaStore.ACTION_PICK_IMAGES).putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MOST)
        else open("image/*").putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
        choose(pick)
    }

    private fun chooseFiles() = choose(open("*/*"))

    private fun open(kind: String): Intent =
        Intent(Intent.ACTION_GET_CONTENT).setType(kind).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)

    @Suppress("DEPRECATION")
    private fun choose(how: Intent) {
        shared = false
        try {
            startActivityForResult(how, CHOOSE)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_LONG).show()
        }
    }

    @Deprecated("The other way needs a library of its own")
    @Suppress("DEPRECATION")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        // Anything else: they went back without choosing or scanning.
        if (result != RESULT_OK || data == null) return
        if (request == CHOOSE) take(urisIn(data))
        else if (request == SCAN) data.getStringExtra(Intents.Scan.RESULT)?.let(::scanned)
    }

    private fun urisIn(data: Intent): List<Uri> {
        val many = data.clipData?.let { clip -> (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } }.orEmpty()
        return many.ifEmpty { listOfNotNull(data.data) }
    }

    /** From the share button of another app. */
    @Suppress("DEPRECATION")
    private fun take(intent: Intent) {
        val uris = when (intent.action) {
            Intent.ACTION_SEND -> {
                val file = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
                if (file == null && !text.isNullOrBlank()) {
                    shared = true
                    return take(text.toString())
                }
                listOfNotNull(file)
            }
            Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty().filterNotNull()
            else -> return
        }
        shared = true
        if (uris.isEmpty()) Toast.makeText(this, R.string.not_a_file, Toast.LENGTH_LONG).show()
        else take(uris)
    }

    private fun take(uris: List<Uri>) {
        if (job != null || pc == null) {
            waiting = uris
            waitingText = null
            return
        }
        coming = true
        thread {
            val all = uris.take(MOST).mapNotNull { Chosen.from(it, contentResolver) }
            val prints = all.take(3).map { Print(it.picture(contentResolver), it.name) }
            runOnUiThread { lay(all, prints, uris.size) }
        }
    }

    private fun take(text: String, secret: Boolean = false) {
        if (job != null || pc == null) {
            waitingText = text
            waiting = emptyList()
            return
        }
        val one = Chosen.from(text)
        lay(listOf(one), listOf(if (one.isText) Print(null, one.name, if (secret) "" else text.take(1500)) else Print(null, one.name)), 1)
    }

    /** What was shared while something else was on its way. */
    private fun takeWaiting() {
        val (uris, text) = waiting to waitingText
        waiting = emptyList()
        waitingText = null
        if (text != null) take(text) else take(uris)
    }

    // ---- Copied ------------------------------------------------------------------------------

    /** Android only lets an app look at what was copied while it is in front. */
    override fun onWindowFocusChanged(has: Boolean) {
        super.onWindowFocusChanged(has)
        if (has && pc != null && job == null && !coming && chosen.isEmpty()) paste(asked = false)
    }

    /** Lays what was copied on the table. Not [asked] for: only if it is news, and not a password. */
    private fun paste(asked: Boolean) {
        val board = getSystemService(ClipboardManager::class.java)
        // Looking at this much is free. Reading it makes Android tell the person.
        val about = board.primaryClipDescription
        val secret = about?.extras?.getBoolean(SENSITIVE) == true
        val now = System.currentTimeMillis()
        if (!asked && (about == null || secret || !isNews(about.timestamp, kept.getLong("copied", 0), now))) return
        if (about != null) kept.edit().putLong("copied", about.timestamp).apply()
        val clip = if (about == null) null else board.primaryClip
        val all = clip?.let { (0 until it.itemCount).map(it::getItemAt) }.orEmpty()
        val uris = all.mapNotNull { it.uri }.filter { it.scheme == ContentResolver.SCHEME_CONTENT }
        val text = all.firstNotNullOfOrNull { one -> (one.text ?: one.uri?.toString())?.toString()?.takeIf { it.isNotBlank() } }
        when {
            uris.isNotEmpty() -> take(uris)
            text != null -> take(text, secret)
            asked -> Toast.makeText(this, R.string.nothing_copied, Toast.LENGTH_LONG).show()
            else -> return
        }
        shared = false
    }

    private var prints: List<Print> = emptyList()

    private fun lay(all: List<Chosen>, those: List<Print>, asked: Int) {
        coming = false
        if (isDestroyed || job != null) return
        if (all.isEmpty()) return ready()
        val heavy = all.find { it.size > LARGEST }
        if (heavy != null) {
            ready()
            lead.text = getString(R.string.heavy, shortName(heavy.name), sizeText(LARGEST))
            return
        }
        chosen = all
        prints = those
        val size = all.sumOf { maxOf(it.size, 0) }
        if (all.first().isText) words = getString(if (those.first().kind == "LINK") R.string.copied_link else R.string.copied_text)
        else words = describe(all) + if (all.all { it.size >= 0 }) ", ${sizeText(size)}" else ""
        if (asked > MOST) words = getString(R.string.first_of, MOST, asked, words)
        layAgain()
    }

    private fun layAgain() {
        lying()
        table.lay(prints)
    }

    // ---- Sending ---------------------------------------------------------------------------

    /** Swiped off the top. The table has shown it leaving; this makes it true. */
    private fun send() {
        val to = pc ?: return askToScan()
        val all = chosen
        val began = SystemClock.uptimeMillis()
        val link = Link(to, wayTo(to.host, this))
        job = link
        val known = all.none { it.size < 0 }
        table.progress(if (known) 0f else -1f)
        show(R.string.sending_title, words, two = Press(R.string.stop_button) { link.stop() })
        watch(link)
        thread {
            val answer = runCatching {
                val now = link.hello()
                now to upload(link, all) { if (known) table.post { if (job === link) table.progress(it) } }
            }
            // The print needs its time to leave and to arrive, however fast the Wi-Fi is.
            Thread.sleep(maxOf(0, LEAVE_MS - (SystemClock.uptimeMillis() - began)))
            runOnUiThread { sent(link, all, answer) }
        }
    }

    /** Answers whether Ctrl+V pastes it on the PC. */
    private fun upload(link: Link, all: List<Chosen>, moved: (Float) -> Unit): Boolean {
        val total = all.sumOf { maxOf(it.size, 0) }.coerceAtLeast(1)
        // Those that got there the last time are still there, unless the PC has thrown them away.
        for (again in listOf(false, true)) {
            if (again) all.forEach { it.id = null }
            var done = 0L
            for (one in all) {
                if (one.id == null) {
                    val from = one.open(contentResolver) ?: throw Unreadable(one.name)
                    one.id = from.use { link.send(one.name, it, one.isText) { sent -> moved((done + sent).toFloat() / total) } }
                }
                done += maxOf(one.size, 0)
                moved(done.toFloat() / total)
            }
            try {
                return link.swipe(all.map { it.id!! })
            } catch (no: Refused) {
                if (no.status != 404 || again) throw no
            }
        }
        return false
    }

    private class Unreadable(val name: String) : Exception()

    /** Stops it when the Wi-Fi has gone. Android would go on hoping for a quarter of an hour. */
    private fun watch(link: Link) {
        table.postDelayed({
            if (job !== link) return@postDelayed
            if (link.isStuck(System.currentTimeMillis())) {
                stuck = true
                link.stop()
            } else watch(link)
        }, 2000)
    }
    private var stuck = false

    private fun sent(link: Link, all: List<Chosen>, answer: Result<Pair<Pc, Boolean>>) {
        job = null
        val byHand = link.stopped && !stuck
        stuck = false
        if (isDestroyed) return
        answer.onSuccess { (there, paste) ->
            // It may have been given another name.
            if (there != pc) remember(there)
            chosen = emptyList()
            if (waiting.isNotEmpty() || waitingText != null) return takeWaiting()
            table.sent()
            val saved = getString(if (all.size == 1) R.string.sent_lead else R.string.sent_many_lead, describe(all))
            show(R.string.sent_title, if (!paste) saved else if (all.first().isText) getString(R.string.sent_paste) else getString(R.string.sent_paste_too, saved), Press(R.string.another_button, ::choosePhotos), Press(R.string.done_button, ::cancel))
        }.onFailure { why ->
            if (why is Refused && why.status == 401) {
                remember(null)
                return askToScan(R.string.scan_forgotten)
            }
            table.comeBack(upset = !byHand)
            if (byHand) return lying()
            val text = when {
                why is Unreadable -> getString(R.string.unreadable_lead, shortName(why.name))
                why is Refused && why.status == 507 -> getString(R.string.full_lead)
                else -> getString(R.string.lost_lead)
            }
            // The PC may have a new address. The code knows it.
            val again = if (why is Refused || why is Unreadable) null else Press(R.string.scan_again_button, ::scan)
            show(R.string.lost_title, text, again, Press(R.string.cancel_button, ::cancel))
        }
    }

    private companion object {
        const val CHOOSE = 1
        const val SCAN = 2
        const val LEAVE_MS = 800L
        /** Set by password managers. The name is only there from Android 13 on, and the mark works before. */
        const val SENSITIVE = "android.content.extra.IS_SENSITIVE"
    }
}
