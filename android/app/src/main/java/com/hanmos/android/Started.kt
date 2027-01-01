package com.hanmos.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The phone has been turned on, or the app has been updated. */
class Started : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) LinkService.run(context)
    }
}
