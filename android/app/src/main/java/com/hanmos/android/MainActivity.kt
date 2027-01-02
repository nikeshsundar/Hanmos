package com.hanmos.android

import android.Manifest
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
import android.provider.Settings
import android.provider.MediaStore
import android.text.TextUtils
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.client.android.Intents
import com.journeyapps.barcodescanner.CaptureActivity
import java.io.IOException
import kotlin.concurrent.thread

/**
 * The one screen there is. Connect to a PC on the Wi-Fi once, choose something, share it here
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
    private lateinit var rows: LinearLayout

    private lateinit var kept: Kept
    private var pc: Pc? = null
    private var chosen: List<Chosen> = emptyList()
        set(those) {
            // What was sent halfway and is not wanted any more only takes up room on the PC.
            val ids = field.filter { it !in those }.mapNotNull { it.id }
            val from = pc
            field = those
            if (ids.isNotEmpty() && from != null) applicationContext.let { thread { runCatching { Link(from, wayTo(from.host, it)).unsend(ids) } } }
        }
    /** Said above the files that lie there, when there were more than fit. */
    private var words = ""
    /** The PC that is being asked now, if any. */
    private var job: Link? = null
    /** That, or something is on its way. */
    private val busy get() = job != null || Sending.shown != null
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
        rows = findViewById(R.id.rows)
        makeRoom()
        table.onSwiped = ::send
        table.onArmed = ::armed
        table.header = findViewById(R.id.header)
        table.onPlaceTouched = { if (pc == null) scan() else choosePhotos() }
        pcName.setOnClickListener { openAbout() }

        // Not when something was shared: that is wanted on the table, and at once.
        if (state == null && intent.action == Intent.ACTION_MAIN) open()
        kept = Kept(this)
        pc = kept.pc
        if (kept.isOld) look(R.string.relink) else if (pc != null && Sending.shown != null) follow() else ready()
        // Opened again from the list of recent apps, it still carries what was shared the last time.
        if (state == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) take(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onStart() {
        super.onStart()
        check()
        LinkService.changed = ::check
        LinkService.run(this)
        if (looking) callOut()
        Sending.seen = ::moved
        SendService.hush(this)
        Sending.shown?.let(::moved)
    }

    /** The PC may have moved, or forgotten this phone, and the other half of the app has noticed it first. */
    private fun check() {
        val known = kept.pc
        if (known != pc && !busy) {
            pc = known
            if (known == null && !looking) return look(R.string.scan_forgotten)
        }
        if (about) drawAbout()
    }

    override fun onStop() {
        LinkService.changed = null
        Sending.seen = null
        search?.stop()
        super.onStop()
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
        looking = false
        about = false
        search?.stop()
        rows.removeAllViews()
        rows.visibility = View.GONE
        title.setText(heading)
        findViewById<View>(R.id.words).accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        lead.text = text
        for ((button, press) in listOf(first to one, second to two, third to three)) {
            button.visibility = if (press == null) View.GONE else View.VISIBLE
            if (press != null) button.setText(press.text)
            button.setOnClickListener { press?.does?.invoke() }
        }
        // A phone that goes to sleep takes its Wi-Fi with it. What is being sent goes on even then, see [Sending].
        window.run { if (job != null) addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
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
        settled = SystemClock.uptimeMillis() + late + 100
        late = 0
    }
    private var late = 0L
    /** When all of that is up. */
    private var settled = 0L

    /** Far enough up. What it said before comes back if the finger does. */
    private fun armed(yes: Boolean) {
        if (yes) said = title.text
        title.text = if (yes) getString(R.string.armed_title) else said
    }
    private var said: CharSequence = ""

    /** Nothing chosen yet. */
    private fun ready() {
        chosen = emptyList()
        if (pc == null) return look()
        table.place()
        show(R.string.ready_title, getString(R.string.ready_lead), Press(R.string.photos_button, ::choosePhotos), Press(R.string.files_button, ::chooseFiles), Press(R.string.paste_button) { paste(asked = true) })
    }

    /** The swipe is what to do here, so the button is the quiet one. */
    private fun lying() = show(R.string.lying_title, words, two = Press(R.string.cancel_button, ::cancel))

    private fun cancel() {
        if (!shared) return ready()
        chosen = emptyList()
        finish()
    }

    // ---- The PC ------------------------------------------------------------------------

    private fun remember(one: Pc?) {
        pc = one
        kept.pc = one
        LinkService.run(this)
    }

    /** On the page that looks for a PC. */
    private var looking = false
    private var search: Search? = null
    private var near: List<Found> = emptyList()
    /** It has bad news to tell, and nothing else may be said over it. */
    private var told = false

    /** Looks around on the Wi-Fi. [why]: what went wrong before. */
    private fun look(why: Int = 0) {
        near = emptyList()
        told = why != 0
        table.search()
        val back = if (pc == null) null else Press(R.string.cancel_button) { if (chosen.isEmpty()) ready() else layAgain() }
        show(R.string.look_title, getString(if (why == 0) R.string.look_lead else why), two = Press(R.string.scan_button, ::scan), three = back)
        looking = true
        callOut()
        val now = search
        // Still nobody. Then there is the other way.
        if (why == 0) table.postDelayed({
            if (looking && search === now && near.isEmpty()) {
                table.scan()
                lead.setText(R.string.look_nobody)
            }
        }, NOBODY_MS)
    }

    private fun callOut() {
        search?.stop()
        lateinit var mine: Search
        mine = Search({ roads(this) }) { one -> runOnUiThread { if (looking && search === mine) heard(one) } }
        search = mine
        thread { mine.run() }
    }

    /** One button for each PC. One is all most people will ever see. */
    private fun heard(one: Found) {
        // As many as there is room for.
        val most = if (resources.configuration.screenHeightDp < 640) 3 else 4
        if (near.size >= most || near.any { it.id == one.id }) return
        if (near.isEmpty()) table.search()
        near = near + one
        if (!told) lead.setText(if (near.size == 1) R.string.look_found else R.string.look_found_many)
        val dp = resources.displayMetrics.density
        val button = Button(this, null, 0, R.style.Press).apply {
            text = getString(R.string.connect_button, one.name)
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            setOnClickListener { connect(one) }
            alpha = 0f
            translationY = 22 * dp
        }
        rows.visibility = View.VISIBLE
        rows.addView(button, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = (10 * dp).toInt() })
        button.animate().alpha(1f).translationY(0f).setStartDelay(maxOf(0, settled - SystemClock.uptimeMillis())).setDuration(340).setInterpolator(DecelerateInterpolator(2.2f))
    }

    /** Knocks. Somebody at the PC says yes once, and never has to again. */
    private fun connect(to: Found) {
        if (to.line == 0) return look(R.string.scan_old)
        // Not with what it says its certificate is. The one it shows is what counts, and the number says whether it is the right one.
        val link = Link(Pc(to.host, to.line, ""), wayTo(to.host, this))
        job = link
        table.search()
        val stop = Press(R.string.cancel_button) { link.stop() }
        show(R.string.joining_title, "", two = stop)
        thread {
            val answer = runCatching {
                val knock = link.knock(Settings.Global.getString(contentResolver, "device_name") ?: Build.MODEL)
                runOnUiThread {
                    if (job !== link) return@runOnUiThread
                    table.search(knock.number.toString())
                    show(R.string.knock_title, getString(R.string.knock_lead, to.name, knock.number), two = stop)
                }
                link.waitFor(knock)
            }
            runOnUiThread {
                job = null
                if (isDestroyed) return@runOnUiThread
                answer.onSuccess(::joined).onFailure {
                    look(when {
                        link.stopped -> 0
                        it is Broken -> R.string.broken
                        it !is Refused -> R.string.scan_lost
                        it.status == 403 -> R.string.knock_no
                        it.status == 410 -> R.string.knock_late
                        it.status == 429 -> R.string.knock_busy
                        else -> R.string.scan_old
                    })
                }
            }
        }
    }

    private fun joined(there: Pc) {
        // It was linked before, and would be there twice.
        pc?.let { was -> if (was.pin == there.pin && was.phone != there.phone) sayBye(was.copy(host = there.host, line = there.line)) }
        remember(there)
        if (kept.photos() == "none") offerPhotos() else goOn()
    }

    private fun goOn() {
        // What was shared, or was lying there when the PC had moved, is still wanted.
        when {
            waiting.isNotEmpty() || waitingText != null -> takeWaiting()
            chosen.isNotEmpty() -> layAgain()
            else -> ready()
        }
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

    /** The code only says where the PC is. From there on it is the same as pressing Connect. */
    private fun scanned(code: String) {
        val place = Pc.placeIn(code) ?: return look(R.string.scan_other)
        table.search()
        show(R.string.joining_title, "")
        thread {
            val line = runCatching { lineAt(place, this) }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                line.onSuccess { connect(Found("", place.first, place.first, it, "")) }.onFailure { look(if (it is TooOld) R.string.scan_old else R.string.scan_lost) }
            }
        }
    }

    // ---- What the PC may have ----------------------------------------------------------------

    /** Asked once, after connecting. */
    private fun offerPhotos() {
        table.pc(TableView.Screen.PHOTO)
        show(R.string.photos_title, getString(R.string.photos_lead, pc?.name.orEmpty()), Press(R.string.photos_yes) { allowPhotos() }, Press(R.string.photos_no) {
            // The notification says that the phone stays connected, and has the button for what was copied.
            if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), ASK_NOTE)
            goOn()
        })
    }

    private fun allowPhotos() {
        kept.showsPhotos = true
        val note = if (Build.VERSION.SDK_INT >= 33) arrayOf(Manifest.permission.POST_NOTIFICATIONS) else emptyArray()
        asked = SystemClock.uptimeMillis()
        requestPermissions(Kept.photoPermissions() + note, ASK_PHOTOS)
    }
    private var asked = 0L

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        LinkService.run(this)
        if (code != ASK_PHOTOS) return
        if (kept.allowed() == "none") {
            kept.showsPhotos = false
            // No dialog came up: Android has been told no twice, and does not ask again.
            if (SystemClock.uptimeMillis() - asked < 400 && !shouldShowRequestPermissionRationale(permissions.firstOrNull().orEmpty())) {
                Toast.makeText(this, R.string.photos_settings, Toast.LENGTH_LONG).show()
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            }
        }
        if (about) openAbout() else goOn()
    }

    /** On the page about the PC. */
    private var about = false

    private fun openAbout() {
        if (pc == null) return look()
        drawAbout()
    }

    private fun drawAbout() {
        val text = if (!kept.stays) R.string.about_off else if (LinkService.now == LinkService.State.ON) R.string.about_on else R.string.about_away
        show(R.string.app_name, getString(text), Press(R.string.done_button) { if (chosen.isEmpty()) ready() else layAgain() }, Press(R.string.leave_button, ::leave))
        title.text = pc?.name.orEmpty()
        about = true
        table.pc(if (kept.stays && LinkService.now == LinkService.State.ON) TableView.Screen.WELL else TableView.Screen.EMPTY)
        val photos = kept.photos()
        row(getString(when (photos) { "all" -> R.string.row_photos_all; "some" -> R.string.row_photos_some; else -> R.string.row_photos_none }), photos != "none") {
            if (photos != "none") kept.showsPhotos = false
            else if (kept.allowed() == "none") return@row allowPhotos()
            else kept.showsPhotos = true
            turned()
        }
        row(getString(if (kept.takesCopies) R.string.row_clip_on else R.string.row_clip_off), kept.takesCopies) {
            kept.takesCopies = !kept.takesCopies
            turned()
        }
        row(getString(if (kept.stays) R.string.row_stays_on else R.string.row_stays_off), kept.stays) {
            kept.stays = !kept.stays
            turned()
        }
    }

    private fun turned() {
        LinkService.run(this)
        drawAbout()
    }

    private fun row(text: String, on: Boolean, does: () -> Unit) {
        val dp = resources.displayMetrics.density
        val button = Button(this, null, 0, if (on) R.style.Press else R.style.Press_Quiet).apply {
            this.text = text
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            setOnClickListener { does() }
        }
        rows.visibility = View.VISIBLE
        rows.addView(button, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = (10 * dp).toInt() })
    }

    private fun leave() {
        val was = pc ?: return look()
        remember(null)
        // The PC may not be there to hear it. Then it can be told there, see "Forget" in its menu.
        sayBye(was)
        look()
    }

    /** More than once if it gets lost: otherwise the PC keeps a phone in its list that is gone. */
    private fun sayBye(to: Pc) {
        val app = applicationContext
        thread {
            for (pause in longArrayOf(0, 1_000, 5_000)) {
                Thread.sleep(pause)
                try {
                    return@thread Link(to, wayTo(to.host, app)).bye()
                } catch (_: Refused) {
                    // It has forgotten this phone already.
                    return@thread
                } catch (why: Exception) {
                    Log.i("Hanmos", "No goodbye: $why")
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
        if (busy || pc == null) {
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
        if (busy || pc == null) {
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
        if (has && pc != null && !busy && !coming && !looking && !about && title.text != getString(R.string.photos_title) && chosen.isEmpty()) paste(asked = false)
    }

    /** Lays what was copied on the table. Not [asked] for: only if it is news, and not a password. */
    private fun paste(asked: Boolean) {
        val board = getSystemService(ClipboardManager::class.java)
        // Looking at this much is free. Reading it makes Android tell the person.
        val about = board.primaryClipDescription
        val secret = about?.extras?.getBoolean(SENSITIVE) == true
        val now = System.currentTimeMillis()
        if (!asked && (about == null || secret || about.label == LinkService.OURS || !isNews(about.timestamp, kept.copied, now))) return
        if (about != null) kept.copied = about.timestamp
        val copied = if (about == null) null else Copied.here(this)
        when {
            copied?.text != null -> take(copied.text, secret)
            copied != null -> take(copied.uris)
            asked -> Toast.makeText(this, R.string.nothing_copied, Toast.LENGTH_LONG).show()
            else -> return
        }
        shared = false
    }

    private var prints: List<Print> = emptyList()

    private fun lay(all: List<Chosen>, those: List<Print>, asked: Int) {
        coming = false
        if (isDestroyed || busy) return
        if (all.isEmpty()) return ready()
        chosen = all
        prints = those
        val size = all.sumOf { maxOf(it.size, 0) }
        if (all.first().isText) words = getString(if (those.first().kind == "LINK") R.string.copied_link else R.string.copied_text)
        else words = describe(this, all) + if (all.all { it.size >= 0 }) ", ${sizeText(size)}" else ""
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
        val to = pc ?: return look()
        val one = Sending(applicationContext, to, chosen, prints, words)
        Sending.shown = one
        one.start()
        onItsWay(one)
    }

    /** Opened again, and it is still on its way, or has got there in the meantime. */
    private fun follow() {
        val one = Sending.shown!!
        chosen = one.all
        prints = one.prints
        words = one.words
        table.onTheirWay(prints)
        onItsWay(one)
    }

    private fun onItsWay(one: Sending) {
        table.progress(one.part)
        show(R.string.sending_title, words, two = Press(R.string.stop_button, one::stop))
    }

    private fun moved(one: Sending) {
        if (one !== Sending.shown) return
        if (one.end != null) {
            // The print needs its time to leave and to arrive, however fast the Wi-Fi is.
            table.postDelayed({ if (Sending.shown === one && Sending.seen != null) sent(one) }, maxOf(0, one.began + LEAVE_MS - SystemClock.uptimeMillis()))
            return
        }
        table.progress(one.part)
        if (one.waits) lead.setText(R.string.sending_waits)
        else if (one.isLong) {
            val now = SystemClock.uptimeMillis()
            if (now - farAt < 1000) return
            farAt = now
            // Nobody wants to have that read out every second. Who asks the table hears how far it is.
            findViewById<View>(R.id.words).accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_NONE
            lead.text = getString(R.string.sending_far, describe(this, one.all), one.far)
        }
        else if (lead.text.toString() == getString(R.string.sending_waits)) lead.text = words
    }

    private var farAt = 0L

    private fun sent(one: Sending) {
        Sending.shown = null
        if (isDestroyed) return
        one.end!!.onSuccess { (there, paste) ->
            // It may have been given another name.
            if (there != pc) remember(there)
            // They are in Downloads, and nobody has to clear them away.
            one.all.forEach { it.id = null }
            chosen = emptyList()
            if (waiting.isNotEmpty() || waitingText != null) return takeWaiting()
            table.sent()
            show(R.string.sent_title, landed(this, one.all, paste), Press(R.string.another_button, ::choosePhotos), Press(R.string.done_button, ::cancel))
        }.onFailure { why ->
            if (why is Refused && why.status == 401) {
                remember(null)
                return look(R.string.scan_forgotten)
            }
            table.comeBack(upset = !one.stopped)
            if (one.stopped) return lying()
            // It was looked for already. Perhaps it is another PC now, or another Wi-Fi.
            val again = if (why is Refused || why is Unreadable) null else Press(R.string.connect_again_button) { look() }
            show(R.string.lost_title, lost(this, one, why), again, Press(R.string.cancel_button, ::cancel))
        }
    }

    private companion object {
        const val CHOOSE = 1
        const val SCAN = 2
        const val LEAVE_MS = 800L
        const val NOBODY_MS = 6000L
        const val ASK_PHOTOS = 1
        const val ASK_NOTE = 2
        /** Set by password managers. The name is only there from Android 13 on, and the mark works before. */
        const val SENSITIVE = "android.content.extra.IS_SENSITIVE"
    }
}
