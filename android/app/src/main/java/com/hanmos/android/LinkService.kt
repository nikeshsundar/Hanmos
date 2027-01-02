package com.hanmos.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * Keeps the line to the PC while the app is not open, so that the PC can show
 * the photos, and what is copied there can be pasted here.
 *
 * It costs next to nothing, because it does nothing: with the screen off there is
 * no timer and no asking whether the PC is still there. The line lies still until
 * the PC wants something, and if it breaks, it is mended when somebody next
 * turns the screen on.
 */
class LinkService : Service() {
    private lateinit var kept: Kept
    private lateinit var gallery: Gallery
    private val main = Handler(Looper.getMainLooper())
    /** What the PC asks for. As many at once as it sends, see AT_ONCE in src/main/phones.ts, and a long video. */
    private val hands = Executors.newFixedThreadPool(7)
    /** What this phone says by itself, one after the other. */
    private val voice = Executors.newSingleThreadExecutor()
    private val bell = Object()
    @Volatile private var closed = false
    @Volatile private var awake = true
    /** Something has happened that makes it worth trying again at once. */
    private var rung = false
    @Volatile private var line: Line? = null
    /** There are new photos, and the PC has not heard of them because this phone was asleep. */
    @Volatile private var news = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        kept = Kept(this)
        gallery = Gallery(contentResolver)
        awake = getSystemService(PowerManager::class.java).isInteractive
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
        )
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE) else startForeground(NOTE, note())
        } catch (why: IllegalStateException) {
            // Android does not allow it just now. It starts when the app is opened.
            Log.w(TAG, "Not allowed to stay", why)
            return stopSelf()
        }
        registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_SCREEN_OFF) })
        val near = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(near, network)
        for (where in listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)) contentResolver.registerContentObserver(where, true, photos)
        ready = true
        thread(name = "line") { stay() }
    }
    private var ready = false

    override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
        // Opened again, or something was changed there.
        if (kept.pc == null || !kept.stays) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Android may have been told only now that it may be shown, and it forgets the one from before.
        if (ready) getSystemService(NotificationManager::class.java).notify(NOTE, note())
        line?.let { if (it.pc.key != kept.pc?.key) it.close() }
        tell()
        ring()
        return START_STICKY
    }

    override fun onDestroy() {
        closed = true
        now = State.OFF
        line?.close()
        ring()
        main.removeCallbacksAndMessages(null)
        hands.shutdownNow()
        voice.shutdownNow()
        if (ready) {
            unregisterReceiver(screen)
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
            contentResolver.unregisterContentObserver(photos)
        }
        super.onDestroy()
    }

    // ---- What happens to the phone ------------------------------------------------------

    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            awake = intent?.action == Intent.ACTION_SCREEN_ON
            // Two seconds of looking at the clock is not worth a word.
            main.removeCallbacks(sayAwake)
            main.postDelayed(sayAwake, if (awake) 0 else 2000)
            if (awake) ring() else gallery.forget()
        }
    }

    private val sayAwake = Runnable { tell() }

    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = ring()
        override fun onLost(network: Network) {
            // The PC was on that one. Otherwise it would take minutes to notice.
            if (line?.network == network) line?.close()
        }
    }

    private val photos = object : ContentObserver(main) {
        override fun onChange(self: Boolean) {
            gallery.forget()
            news = true
            // The camera writes one photo in several steps.
            main.removeCallbacks(sayPhotos)
            main.postDelayed(sayPhotos, 1500)
        }
    }

    private val sayPhotos = Runnable { if (awake) tell() }

    /** Says what this phone is up to. Nobody there to hear it is a broken line. */
    private fun tell() {
        val to = line ?: return
        val what = about().put("changed", news)
        news = false
        try {
            voice.execute {
                try {
                    to.post("/say", what)
                } catch (why: IOException) {
                    Log.i(TAG, "The line is gone: $why")
                    to.close()
                }
            }
        } catch (_: RejectedExecutionException) {
            // It is closing.
        }
    }

    private fun about() = JSONObject().put("awake", awake).put("photos", kept.photos()).put("clip", kept.takesCopies)

    private fun ring() = synchronized(bell) {
        rung = true
        bell.notifyAll()
    }

    // ---- The line --------------------------------------------------------------------------

    private fun stay() {
        var tries = 0
        while (!closed) {
            val pc = kept.pc ?: break
            synchronized(bell) { rung = false }
            // On mobile data only. The PC is at home.
            if (roads(this).isEmpty()) {
                say(State.AWAY)
                pause(Long.MAX_VALUE)
                continue
            }
            try {
                call(pc)
            } catch (why: Refused) {
                if (why.status == 401) {
                    forgotten(pc)
                    break
                }
                Log.i(TAG, "The PC said ${why.status}")
            } catch (why: Exception) {
                Log.i(TAG, "No line: $why")
            }
            line = null
            if (closed) break
            // It was a good one. Whatever broke it may be over already.
            if (now == State.ON) tries = 0
            say(State.AWAY)
            pause(PAUSES[minOf(tries++, PAUSES.size - 1)])
        }
        main.post { stopSelf() }
    }

    /** Until it is worth trying again. Asleep that is only when something happens. */
    private fun pause(atMost: Long) = synchronized(bell) {
        val until = if (atMost == Long.MAX_VALUE) atMost else SystemClock.elapsedRealtime() + atMost
        // Not at once even then: a Wi-Fi on the edge comes and goes all the time.
        bell.wait(1000)
        while (!closed && !rung) {
            val left = until - SystemClock.elapsedRealtime()
            if (!awake || until == Long.MAX_VALUE) bell.wait()
            else if (left <= 0) break
            else bell.wait(left)
        }
    }

    /** Stays on the line until it ends. */
    private fun call(pc: Pc) {
        val first = Line(pc, this)
        line = first
        val stream = try {
            first.join(about())
        } catch (why: Refused) {
            throw why
        } catch (why: IOException) {
            first.close()
            // Perhaps the PC has another address now. Looking for it is loud, so not with the screen off.
            val there = (if (awake && !closed) findAgain(pc, this) { !closed } else null) ?: throw why
            if (!kept.update(there)) return
            Line(there, this).let {
                line = it
                it.join(about())
            }
        }
        val to = line!!
        // It was closed while it was being opened.
        if (closed) return to.close()
        try {
            stream.bufferedReader().use { words ->
                while (!closed) hear(to, JSONObject(words.readLine() ?: break))
            }
        } finally {
            to.close()
        }
    }

    private fun hear(from: Line, said: JSONObject) {
        when {
            said.has("ask") -> {
                // Woken by the PC. The phone would be asleep again before the photo is out. A long film is out when it is out.
                val film = said.optString("ask") == "file"
                val hold = hold(if (film) 12 * 60 * 60_000L else 30_000L)
                val wifi = if (film) Sending.fastWifi(this).apply { acquire() } else null
                try {
                    hands.execute {
                        try {
                            answer(from, said)
                        } catch (why: Exception) {
                            Log.i(TAG, "No answer: $why")
                        } finally {
                            wifi?.release()
                            if (hold.isHeld) hold.release()
                        }
                    }
                } catch (_: RejectedExecutionException) {
                    wifi?.release()
                    hold.release()
                }
            }
            said.has("clip") -> {
                if (!kept.takesCopies) return
                if (said.has("text")) put(ClipData.newPlainText(OURS, said.getString("text")))
                else hands.execute { runCatching { putPicture(from, said.getString("clip")) }.onFailure { Log.i(TAG, "No picture: $it") } }
            }
            said.has("pc") -> {
                val name = said.getString("pc")
                kept.update(from.pc.copy(name = name))
                say(State.ON)
            }
        }
    }

    @SuppressLint("WakelockTimeout")
    private fun hold(atMost: Long): PowerManager.WakeLock =
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hanmos:answer").apply {
            setReferenceCounted(false)
            acquire(atMost)
        }

    private fun answer(to: Line, said: JSONObject) {
        val id = said.getString("id")
        val what = said.getString("ask")
        // Asked every time: the person may have changed their mind a moment ago.
        if (kept.photos() == "none") return to.reply(id, null)
        if (what == "list") {
            val (at, before) = if (said.has("before")) said.getLong("when") to said.getString("before").toLong() else null to null
            return to.reply(id, gallery.page(said.optString("kind"), said.optInt("most", 100), at, before).toString().toByteArray())
        }
        val photo = gallery.find(said.getString("photo").toLong()) ?: return to.reply(id, null)
        when (what) {
            "thumb" -> to.reply(id, gallery.thumb(photo))
            "view" -> to.reply(id, gallery.view(photo))
            // The PC may have the beginning of it already.
            "file" -> to.reply(id, photo, said.optLong("from")) { gallery.open(photo) }
            else -> to.reply(id, null)
        }
    }

    /** This phone may write on its clipboard at any time. Only reading it is for the app in front. */
    private fun put(clip: ClipData) {
        main.post { getSystemService(ClipboardManager::class.java).setPrimaryClip(clip) }
    }

    private fun putPicture(from: Line, id: String) {
        val folder = File(cacheDir, "copied").apply { mkdirs() }
        // The one before is not on the clipboard any more in a moment.
        folder.listFiles()?.forEach { it.delete() }
        // A name of its own each time, or an app shows the one it remembers.
        val file = File(folder, "Copied ${System.currentTimeMillis()}.png")
        from.fetch("/clip/$id", file)
        put(ClipData.newUri(contentResolver, OURS, FileProvider.getUriForFile(this, "$packageName.copied", file)))
    }

    /** Somebody at the PC has chosen "Forget all phones". */
    private fun forgotten(pc: Pc) {
        kept.forget(pc)
        main.post { changed?.invoke() }
    }

    // ---- What it says up there ----------------------------------------------------------------

    private fun say(state: State) {
        if (now == state) return
        now = state
        main.post {
            if (!closed) getSystemService(NotificationManager::class.java).notify(NOTE, note())
            changed?.invoke()
        }
    }

    private fun note(): Notification {
        val name = kept.pc?.name.orEmpty()
        fun to(what: Class<*>, code: Int) = PendingIntent.getActivity(this, code, Intent(this, what).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val one = Notification.Builder(this, CHANNEL)
            .setGroup(CHANNEL)
            .setSmallIcon(R.drawable.mark_plain)
            .setColor(getColor(R.color.table))
            .setContentTitle(getString(if (now == State.ON) R.string.note_on else R.string.note_away, name))
            .setContentIntent(to(MainActivity::class.java, 0))
            .setOngoing(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_SECRET)
        if (now == State.ON) one.addAction(Notification.Action.Builder(null, getString(R.string.note_copied), to(CopyActivity::class.java, 1)).build())
        return one.build()
    }

    enum class State { OFF, AWAY, ON }

    companion object {
        private const val TAG = "Hanmos"
        private const val CHANNEL = "line"
        private const val NOTE = 1
        /** With the screen on. The PC is most likely just not there, and comes with the next Wi-Fi. */
        private val PAUSES = longArrayOf(3_000, 10_000, 30_000, 60_000, 180_000)
        /** What came from the PC is not news to send back there. */
        const val OURS = "Hanmos"

        @Volatile var now = State.OFF
            private set
        /** The app, if it is open. On the main thread. */
        var changed: (() -> Unit)? = null

        /** Starts it, or tells it that something has changed. */
        fun run(context: Context) {
            val kept = Kept(context)
            val service = Intent(context, LinkService::class.java)
            if (kept.pc == null || !kept.stays) context.stopService(service)
            else try {
                context.startForegroundService(service)
            } catch (why: IllegalStateException) {
                Log.w(TAG, "Not allowed to start", why)
            }
        }
    }
}

/** The line that stays open, and the answers that go beside it. They use the same connections again and again. */
private class Line(val pc: Pc, private val context: Context) {
    private val guard = Pinned.to(pc.pin)
    private val way = wayTo(pc.host, context)
    val network: Network? = networkTo(pc.host, context)
    @Volatile private var stream: Socket? = null
    @Volatile private var closed = false

    private fun open(method: String, path: String, wait: Int = 20_000): HttpURLConnection = guard.guard(way(URL("https://${pc.host}:${pc.line}$path"))).apply {
        requestMethod = method
        connectTimeout = 5_000
        readTimeout = wait
        useCaches = false
        instanceFollowRedirects = false
        setRequestProperty("Authorization", "Hanmos ${pc.phone}.${pc.key}")
    }

    /**
     * Written by hand, because the ready-made ones give up on a line that is
     * quiet, and this one is quiet all day. In the oldest HTTP there is: there,
     * what comes is simply what was said, until the line ends.
     */
    fun join(about: JSONObject): InputStream {
        val body = about.toString().toByteArray()
        if (network == null && isMobile(pc.host, context)) throw ConnectException("There is only mobile data")
        val one = guard.call(pc.host, pc.line, network) { stream = it }
        stream = one
        one.outputStream.run {
            write("POST /line HTTP/1.0\r\nHost: ${pc.host}\r\nAuthorization: Hanmos ${pc.phone}.${pc.key}\r\nContent-Length: ${body.size}\r\n\r\n".toByteArray() + body)
            flush()
        }
        val from = one.inputStream.buffered()
        val status = lineOf(from).split(' ').getOrNull(1)?.toIntOrNull() ?: throw IOException("No answer")
        while (lineOf(from).isNotEmpty()) Unit
        if (status != 200) {
            one.close()
            throw Refused(status)
        }
        if (closed) throw IOException("Closed")
        // From here on it is right that nothing comes.
        one.soTimeout = 0
        return from
    }

    private fun lineOf(from: InputStream): String {
        val said = StringBuilder()
        while (said.length < 8000) {
            val one = from.read()
            if (one < 0) throw IOException("The line ended")
            if (one == '\n'.code) break
            if (one != '\r'.code) said.append(one.toChar())
        }
        return said.toString()
    }

    fun close() {
        closed = true
        // Closing says goodbye, and that is the network again.
        stream?.let { thread { runCatching { it.close() } } }
    }

    /** The connection from before may have been given up by the PC a moment ago. */
    private fun twice(does: () -> Unit) = try { does() } catch (why: IOException) { if (why is Refused || closed) throw why else does() }

    fun post(path: String, what: JSONObject) = twice { finish(open("POST", path, 6_000).also { write(it, what.toString().toByteArray()) }) }

    /** Null: it cannot be had. */
    fun reply(id: String, bytes: ByteArray?) = twice {
        finish(open("POST", "/reply/$id").also {
            it.setRequestProperty("X-Hanmos", if (bytes == null) "no" else "ok")
            write(it, bytes ?: ByteArray(0))
        })
    }

    /** As it is, however large, from the byte [at] on. If it breaks off later, the PC asks for the rest itself. */
    fun reply(id: String, photo: Photo, at: Long, from: () -> InputStream?) = twice { from()?.use { reply(id, photo, at, it) } ?: reply(id, null) }

    private fun reply(id: String, photo: Photo, at: Long, from: InputStream) = finish(open("POST", "/reply/$id").also {
        from.jump(at)
        it.setRequestProperty("X-From", at.toString())
        it.setRequestProperty("X-Hanmos", "ok")
        it.setRequestProperty("X-Name", URLEncoder.encode(photo.name, "UTF-8").replace("+", "%20"))
        it.setRequestProperty("X-Size", photo.size.toString())
        it.setChunkedStreamingMode(64 * 1024)
        it.doOutput = true
        pour(from, it)
    })

    fun fetch(path: String, into: File) {
        val one = open("GET", path)
        if (one.responseCode != 200) return finish(one)
        one.inputStream.use { from -> into.outputStream().use { from.copyTo(it) } }
    }

    private fun write(to: HttpURLConnection, bytes: ByteArray) {
        to.doOutput = true
        to.setFixedLengthStreamingMode(bytes.size)
        to.outputStream.use { it.write(bytes) }
    }

    /** Read to the end and not closed, so that the next one can use the same connection. */
    private fun finish(one: HttpURLConnection) {
        val status = one.responseCode
        (if (status < 400) one.inputStream else one.errorStream)?.use { it.readBytes() }
        if (status != 200) throw Refused(status)
    }
}
