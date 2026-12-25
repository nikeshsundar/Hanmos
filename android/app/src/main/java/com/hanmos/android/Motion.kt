package com.hanmos.android

import android.graphics.Canvas
import android.graphics.Paint
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

/**
 * Something with weight, on a spring. Unlike an animation with a set time it can be
 * grabbed, thrown and sent elsewhere halfway, and it goes on from the speed it has.
 */
class Spring(private val stiffness: Float, private val damping: Float, at: Float = 0f) {
    var at = at
        private set
    var speed = 0f
    /** Where it wants to be. */
    var to = at

    fun snap(value: Float) {
        at = value
        to = value
        speed = 0f
    }

    /** Pulled there, and let go. */
    fun from(value: Float, thrown: Float = 0f) {
        at = value
        speed = thrown
    }

    fun step(seconds: Float) {
        // In short steps: a phone that stutters must not throw things off the table.
        var left = seconds.coerceAtMost(LONGEST)
        while (left > 0f) {
            val part = minOf(left, 1 / 120f)
            speed += ((to - at) * stiffness - speed * damping) * part
            at += speed * part
            left -= part
        }
    }

    fun rests(near: Float): Boolean = abs(to - at) < near && abs(speed) < near * 10
}

/** After a stutter it goes on from where it was, and does not try to catch up. */
const val LONGEST = 1 / 20f

/** Scraps of paper: thrown up, and fluttering down. All in dp. */
class Scraps(private val random: Random = Random.Default) {
    private class Scrap(var x: Float, var y: Float, var overX: Float, var overY: Float, val size: Float, val colour: Int, var turn: Float, val spin: Float, val life: Float) {
        var age = 0f
    }

    private val all = ArrayList<Scrap>()
    val none get() = all.isEmpty()

    fun clear() = all.clear()

    /** A handful of them, straight up from here and to both sides. */
    fun burst(x: Float, y: Float, wide: Float, count: Int, strength: Float, colours: IntArray) = repeat(count) {
        val way = -PI / 2 + (random.nextFloat() - 0.5f) * 2.3f
        val fast = strength * (0.35f + 0.65f * random.nextFloat())
        all += Scrap(
            x + (random.nextFloat() - 0.5f) * wide, y,
            (cos(way) * fast).toFloat(), (sin(way) * fast).toFloat(),
            6f + 8f * random.nextFloat(), colours[random.nextInt(colours.size)],
            random.nextFloat() * 360, (random.nextFloat() - 0.5f) * 900, 1.3f + 1.1f * random.nextFloat()
        )
    }

    fun step(seconds: Float) {
        val part = seconds.coerceAtMost(LONGEST)
        // Paper is all surface: the air takes its speed away at once, and then it sinks.
        val air = exp(-2.6f * part)
        for (one in all) {
            one.age += part
            one.overX = one.overX * air + sin(one.age * 7 + one.spin) * 60 * part
            one.overY = one.overY * air + 620 * part
            one.x += one.overX * part
            one.y += one.overY * part
            one.turn += one.spin * part
        }
        all.removeAll { it.age > it.life }
    }

    fun draw(canvas: Canvas, paint: Paint, dp: Float) {
        for (one in all) {
            canvas.save()
            canvas.translate(one.x * dp, one.y * dp)
            canvas.rotate(one.turn)
            // It turns over as it falls, so it is seen from the side now and then.
            canvas.scale(1f, cos(one.age * 9 + one.spin).let { if (abs(it) < 0.12f) 0.12f else it })
            paint.color = one.colour
            paint.alpha = (255 * ((one.life - one.age) / 0.4f).coerceIn(0f, 1f)).toInt()
            val half = one.size / 2 * dp
            canvas.drawRect(-half, -half * 0.7f, half, half * 0.7f, paint)
            canvas.restore()
        }
    }
}

/** From 0 to 1 between two moments, slow at both ends. */
fun ease(now: Float, from: Float, to: Float): Float {
    val t = ((now - from) / (to - from)).coerceIn(0f, 1f)
    return t * t * (3 - 2 * t)
}
