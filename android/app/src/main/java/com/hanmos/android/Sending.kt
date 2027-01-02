package com.hanmos.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.widget.Toast
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * Something on its way to the PC. It belongs to no screen: a long film goes on
 * when the app is closed and the phone lies in a pocket.
 */
class Sending(private val app: Context, private val to: Pc, val all: List<Chosen>, val prints: List<Print> = emptyList(), val words: String = "") {
    private val link = Link(to, wayTo(to.host, app))
    private val total = all.sumOf { maxOf(it.size, 0) }
    private val pace = Pace()
    val began = SystemClock.uptimeMillis()
    private var movedAt = began

    @Volatile private var have = 0L
    /** The Wi-Fi is gone just now. */
    @Volatile var waits = false
        private set
    /** Null as long as it is on its way. Then where it landed, and whether Ctrl+V pastes it there. */
    @Volatile var end: Result<Pair<Pc, Boolean>>? = null
        private set

    val stopped get() = link.stopped
    fun stop() = link.stop()

    /** From 0 to 1. Less than 0: nobody knows. */
    val part get() = if (all.any { it.size < 0 }) -1f else (have.toDouble() / maxOf(total, 1)).toFloat()
    /** People want to know how long it takes, and that they need not wait for it. */
    val isLong get() = total >= LONG

    val far: String get() = farText(have, total, if (waits) 0.0 else pace.at(have, SystemClock.elapsedRealtime()))

    fun start() {
        going += this
        // A text is there before anybody could look away.
        if (all.any { !it.isText }) SendService.run(app, this)
        thread(name = "sending") {
            val answer = awake { runCatching { Courier(link, ::find, { it.open(app.contentResolver) }, says = ::says).bring(all) } }
            answer.onSuccess { (there) -> Kept(app).update(there) }.onFailure { Log.i("Hanmos", "Not sent: $it") }
            end = answer
            going -= this
            main.post { over() }
        }
        main.postDelayed(::watch, 2000)
    }

    /** Cuts the line when nothing moves on it. Android would go on hoping for a quarter of an hour. */
    private fun watch() {
        if (end != null) return
        if (link.isStuck(System.currentTimeMillis())) link.cut()
        main.postDelayed(::watch, 2000)
    }

    private fun find(looking: Boolean): Way? {
        // The other half of the app may have found it already.
        val known = Kept(app).pc?.takeIf { it.key == to.key } ?: to
        val there = if (looking) findAgain(known, app) { !link.stopped }?.also { Kept(app).update(it) } else known
        return there?.let { Way(it, wayTo(it.host, app)) }
    }

    private fun says(now: Long, waiting: Boolean) {
        val before = waits
        if (now >= 0) have = now
        waits = waiting
        val time = SystemClock.uptimeMillis()
        if (before == waiting && time - movedAt < 250) return
        movedAt = time
        pace.at(have, SystemClock.elapsedRealtime())
        main.post {
            if (end != null) return@post
            seen?.invoke(this)
            SendService.now?.draw()
        }
    }

    private fun over() {
        SendService.now?.draw()
        val looks = seen
        if (looks != null && shown === this) looks(this)
        else if (!stopped && all.any { !it.isText }) SendService.tell(app, this)
    }

    /** With the screen off, the phone would fall asleep in the middle of it, and the Wi-Fi with it. */
    @SuppressLint("WakelockTimeout")
    private fun <T> awake(does: () -> T): T {
        val phone = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hanmos:sending")
        val wifi = fastWifi(app)
        phone.acquire()
        wifi.acquire()
        try {
            return does()
        } finally {
            wifi.release()
            phone.release()
        }
    }

    companion object {
        /** From here on it takes more than a moment. */
        const val LONG = 200_000_000L
        private val main = Handler(Looper.getMainLooper())

        val going = CopyOnWriteArrayList<Sending>()
        /** The one that was swiped in the app. It stays here until somebody has seen how it ended. On the main thread, like all below. */
        @SuppressLint("StaticFieldLeak") // It knows the app, which is there as long as this is, and no screen.
        var shown: Sending? = null
        /** The app, if it is open. */
        var seen: ((Sending) -> Unit)? = null

        @Suppress("DEPRECATION")
        fun fastWifi(app: Context): WifiManager.WifiLock =
            app.applicationContext.getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "hanmos").apply { setReferenceCounted(false) }
    }
}

/** Shows that something is on its way, which is also what Android asks for to let it go on. */
class SendService : Service() {
    private val notes get() = getSystemService(NotificationManager::class.java)
    private var drawnAt = 0L
    private var drawnWaits = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
        // From its own button. Nothing else can start it like that.
        if (intent?.action == STOP) Sending.going.forEach { it.stop() }
        channel(this)
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE) else startForeground(NOTE, note())
        } catch (why: IllegalStateException) {
            Log.w("Hanmos", "Not allowed to stay", why)
            stopSelf()
            return START_NOT_STICKY
        }
        now = this
        // It may have been faster than this.
        if (Sending.going.isEmpty()) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (now === this) now = null
        super.onDestroy()
    }

    /** On the main thread. */
    fun draw() {
        val one = Sending.going.firstOrNull() ?: return stopSelf()
        val time = SystemClock.uptimeMillis()
        // Android drops some of them if there are too many, and it may be the last one.
        if (time - drawnAt < 1000 && one.waits == drawnWaits) return
        drawnAt = time
        drawnWaits = one.waits
        notes.notify(NOTE, note())
    }

    private fun note(): Notification {
        val one = Sending.going.firstOrNull()
        val name = one?.all.orEmpty().let { if (it.isEmpty()) "" else describe(this, it) }
        return base(this)
            .setContentTitle(getString(if (one?.waits == true) R.string.note_waits else R.string.note_sending, name))
            .setContentText(if (one == null || one.part < 0) "" else one.far)
            .setProgress(1000, ((one?.part ?: 0f) * 1000).toInt(), one == null || one.part < 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .addAction(Notification.Action.Builder(null, getString(R.string.stop_button), PendingIntent.getService(this, 3, Intent(this, SendService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)).build())
            .build()
    }

    companion object {
        private const val STOP = "stop"
        private const val CHANNEL = "sending"
        private const val NOTE = 2
        private const val OVER = 3
        private const val MOMENT = 10_000L

        var now: SendService? = null
            private set

        /** Somebody is looking. */
        fun hush(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(OVER)

        fun run(app: Context, one: Sending) {
            hush(app)
            val service = Intent(app, SendService::class.java)
            // What another app has given to the screen is taken back when the screen closes. Given on to this, it stays until this has ended.
            val uris = one.all.mapNotNull { it.uri }
            val with = Intent(service).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (uris.isNotEmpty()) with.clipData = ClipData.newRawUri("", uris.first()).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
            for (way in listOf(with, service)) try {
                app.startForegroundService(way)
                return
            } catch (why: SecurityException) {
                Log.w("Hanmos", "Cannot be given on", why)
            } catch (why: IllegalStateException) {
                // It still goes on as long as the app is open.
                return Unit.also { Log.w("Hanmos", "Not allowed to start", why) }
            }
        }

        private fun channel(context: Context) = context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.channel_sending), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
        )

        private fun base(context: Context) = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.mark_plain)
            // Put together with the one that is always there, both would be folded up, and their buttons with them.
            .setGroup(CHANNEL)
            .setColor(context.getColor(R.color.table))
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_SECRET)
            .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))

        /** How it ended, when nobody was looking. */
        fun tell(context: Context, one: Sending) {
            // Whoever has just tapped is still looking, and has nothing to clear away afterwards.
            if (SystemClock.uptimeMillis() - one.began < MOMENT) one.end!!.onSuccess { (there, paste) ->
                val text = if (paste) context.getString(R.string.copy_done, there.name) else landed(context, one.all, false)
                return Toast.makeText(context, text, Toast.LENGTH_LONG).show()
            }
            val (title, text) = one.end!!.fold(
                { (_, paste) -> context.getString(R.string.sent_title) to landed(context, one.all, paste) },
                { why -> context.getString(R.string.lost_title) to lost(context, one, why) }
            )
            val notes = context.getSystemService(NotificationManager::class.java)
            if (!notes.areNotificationsEnabled()) return Toast.makeText(context, if (one.end!!.isSuccess) text else "$title. $text", Toast.LENGTH_LONG).show()
            channel(context)
            notes.notify(OVER, base(context).setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true).build())
        }
    }
}

fun describe(context: Context, all: List<Chosen>): String =
    shortName(all.first().name).let { if (all.size == 1) it else context.getString(R.string.and_more, it, all.size - 1) }

/** What is true when it is there. */
fun landed(context: Context, all: List<Chosen>, paste: Boolean): String {
    if (all.first().isText) return context.getString(R.string.sent_paste)
    val saved = context.getString(if (all.size == 1) R.string.sent_lead else R.string.sent_many_lead, describe(context, all))
    return if (paste) context.getString(R.string.sent_paste_too, saved) else saved
}

/** What went wrong, and what helps. */
fun lost(context: Context, one: Sending, why: Throwable): String = when {
    why is Unreadable -> context.getString(R.string.unreadable_lead, shortName(why.name))
    why is Refused && why.status == 401 -> context.getString(R.string.scan_forgotten)
    // Older than this app, and it cannot take files this large.
    why is Refused && why.status == 413 -> context.getString(R.string.scan_old)
    why is Refused && why.status == 507 -> why.said?.takeIf { it.has("needs") }?.let { context.getString(R.string.no_room, sizeText(it.getLong("needs")), sizeText(it.getLong("free"))) } ?: context.getString(R.string.full_lead)
    else -> context.getString(if (one.part > 0) R.string.lost_more_lead else R.string.lost_lead)
}
