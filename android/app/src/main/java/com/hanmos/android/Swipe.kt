package com.hanmos.android

import kotlin.math.abs

/**
 * Whether letting go here sends it. All in dp and dp a second, and up is less
 * than nothing, as on the screen.
 *
 * A flick counts, however short, and so does pushing it slowly most of the way.
 * Bringing it back down, or wiping sideways, does not.
 */
fun isSwipeUp(dx: Float, dy: Float, speed: Float, room: Float): Boolean {
    if (dy >= 0 || abs(dx) > abs(dy) * 1.4f) return false
    if (speed > FLICK / 2) return false
    return (speed < -FLICK && dy < -SLIP) || dy < -room * FAR
}

private const val FLICK = 650f
/** Less than this is a finger being put down. */
private const val SLIP = 24f
/** Of the height of the free part of the screen. */
const val FAR = 0.38f
