package com.hanmos.android

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** "Copy to PC" among the quick settings. */
class CopyTile : TileService() {
    override fun onStartListening() {
        qsTile?.run {
            state = if (Kept(this@CopyTile).pc == null) Tile.STATE_UNAVAILABLE else Tile.STATE_INACTIVE
            updateTile()
        }
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    @Suppress("DEPRECATION")
    override fun onClick() = unlockAndRun {
        val copy = Intent(this, CopyActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 2, copy, PendingIntent.FLAG_IMMUTABLE))
        else startActivityAndCollapse(copy)
    }
}
