package com.hanmos.android

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** What this phone remembers: its PC, and what that PC may have. */
class Kept(private val context: Context) {
    private val kept = context.getSharedPreferences("pc", Context.MODE_PRIVATE)

    /** Null also for one from before the line was encrypted. That one has to be linked again. */
    var pc: Pc?
        get() {
            fun text(of: String) = kept.getString(of, null).orEmpty()
            val one = Pc(text("host"), kept.getInt("line", 0), text("pin"), text("phone"), text("key"), text("name"))
            return if (one.host.isEmpty() || one.pin.isEmpty() || one.phone.isEmpty()) null else one
        }
        set(one) = synchronized(LOCK) { kept.edit().run {
            for (old in listOf("address", "host", "line", "pin", "phone", "key", "name")) remove(old)
            if (one != null) putString("host", one.host).putInt("line", one.line).putString("pin", one.pin).putString("phone", one.phone).putString("key", one.key).putString("name", one.name)
            apply()
        } }

    /** It has another address or name now. Not if somebody has disconnected in the meantime, or connected to another one. */
    fun update(one: Pc): Boolean = synchronized(LOCK) { (pc?.key == one.key).also { if (it && pc != one) pc = one } }

    /** The PC does not know this phone any more. */
    fun forget(one: Pc) = synchronized(LOCK) { if (pc?.key == one.key) pc = null }

    val isOld get() = pc == null && kept.contains("address")

    /** When the thing was copied that was shown last. */
    var copied: Long
        get() = kept.getLong("copied", 0)
        set(at) = kept.edit().putLong("copied", at).apply()

    /** Stays on the line when the app is not open. */
    var stays: Boolean
        get() = kept.getBoolean("stays", true)
        set(yes) = kept.edit().putBoolean("stays", yes).apply()

    /** What is copied on the PC can be pasted here. */
    var takesCopies: Boolean
        get() = kept.getBoolean("clip", true)
        set(yes) = kept.edit().putBoolean("clip", yes).apply()

    /** The person has said yes to it here. Android has to say yes as well, see [photos]. */
    var showsPhotos: Boolean
        get() = kept.getBoolean("photos", false)
        set(yes) = kept.edit().putBoolean("photos", yes).apply()

    private fun may(what: String) = context.checkSelfPermission(what) == PackageManager.PERMISSION_GRANTED

    /** Which photos Android lets this app see. */
    fun allowed(): String = when {
        Build.VERSION.SDK_INT < 33 -> if (may(Manifest.permission.READ_EXTERNAL_STORAGE)) "all" else "none"
        may(Manifest.permission.READ_MEDIA_IMAGES) || may(Manifest.permission.READ_MEDIA_VIDEO) -> "all"
        Build.VERSION.SDK_INT >= 34 && may(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> "some"
        else -> "none"
    }

    /** And which the PC may see. */
    fun photos(): String = if (showsPhotos) allowed() else "none"

    companion object {
        private val LOCK = Any()

        /** What to ask Android for, for the photos. */
        fun photoPermissions(): Array<String> = when {
            Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
            Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
            else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
    }
}
