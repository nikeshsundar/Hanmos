package com.hanmos.android

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Bundle
import android.util.AttributeSet
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.animation.DecelerateInterpolator
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** A file as something to hold: a photo with a white edge, or a sheet of paper with its kind on it. */
class Print(val picture: Bitmap?, name: String) {
    val kind = splitName(name).second.drop(1).take(5).uppercase().ifEmpty { "FILE" }
    val stem = splitName(name).first
    val ratio = if (picture != null) (picture.width.toFloat() / picture.height).coerceIn(0.4f, 2.5f) else 900f / 1180f
}

/**
 * The blue table, with the prints lying on it. Swiping them off the top sends
 * them. It knows nothing of files or of the PC: it only says that it happened.
 */
class TableView(context: Context, attributes: AttributeSet?) : View(context, attributes) {
    enum class Shows { NOTHING, SCAN, PLACE, PRINTS, SENDING, SENT }

    var onSwiped: () -> Unit = {}
    var onPlaceTouched: () -> Unit = {}

    var shows = Shows.NOTHING
        private set
    private var prints: List<Print> = emptyList()
    /** The free part of the screen, between the name of the PC and the words. */
    private val room = RectF()

    /** Where the prints have been moved to from where they lie. */
    private var dx = 0f
    private var dy = 0f
    private var downX = 0f
    private var downY = 0f
    private var held = false
    private var speed: VelocityTracker? = null
    private var moving: ValueAnimator? = null
    /** Goes round and round: the nudge that shows how it is done, and the arrows on the way. */
    private var clock: ValueAnimator? = null
    private var beat = 0f

    private val dp = resources.displayMetrics.density
    private val bold: Typeface = resources.getFont(R.font.familjen).let { Typeface.create(it, 700, false) }
    private val medium: Typeface = resources.getFont(R.font.familjen)
    private val paper = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = context.getColor(R.color.paper)
        setShadowLayer(14 * dp, 5 * dp, 9 * dp, 0x66070D33)
    }
    private val photo = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val words = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val dashes = DashPathEffect(floatArrayOf(10 * dp, 9 * dp), 0f)
    private val path = Path()
    private val box = RectF()

    fun setRoom(top: Float, bottom: Float) {
        room.set(0f, top, width.toFloat(), bottom)
        invalidate()
    }

    // ---- What lies on it ---------------------------------------------------------------

    fun clear() = show(Shows.NOTHING)

    /** Looking for the code on the PC. */
    fun scan() = show(Shows.SCAN)

    /** An empty place, waiting for something to be put there. */
    fun place() = show(Shows.PLACE)

    /** They come up from below, where the thumb is. */
    fun lay(those: List<Print>) {
        prints = those.take(3).reversed()
        show(Shows.PRINTS)
        dy = height * 0.5f
        move(0f, 0f, 380)
    }

    /** It did not get through, so they come back down from where they went. */
    fun comeBack() {
        show(Shows.PRINTS)
        dy = -height.toFloat()
        move(0f, 0f, 460)
    }

    fun sent() {
        show(Shows.SENT)
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    }

    private fun show(what: Shows) {
        moving?.cancel()
        shows = what
        dx = 0f
        dy = 0f
        letGo()
        clock?.cancel()
        clock = null
        beat = 0f
        // Off in the phone's settings means off here too.
        if ((what == Shows.PRINTS || what == Shows.SENDING) && ValueAnimator.areAnimatorsEnabled()) {
            clock = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = if (what == Shows.PRINTS) 2800 else 1300
                startDelay = if (what == Shows.PRINTS) 900 else 0
                repeatCount = ValueAnimator.INFINITE
                interpolator = null
                addUpdateListener {
                    beat = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }
        if (what == Shows.SENT) {
            clock = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 340
                addUpdateListener {
                    beat = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }
        invalidate()
    }

    override fun onDetachedFromWindow() {
        moving?.cancel()
        clock?.cancel()
        super.onDetachedFromWindow()
    }

    private fun move(toX: Float, toY: Float, long: Long, then: () -> Unit = {}) {
        moving?.cancel()
        val (fromX, fromY) = dx to dy
        moving = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = long
            interpolator = DecelerateInterpolator(1.6f)
            addUpdateListener {
                val t = it.animatedValue as Float
                dx = fromX + (toX - fromX) * t
                dy = fromY + (toY - fromY) * t
                invalidate()
                if (t == 1f) then()
            }
            start()
        }
    }

    // ---- The swipe -----------------------------------------------------------------------

    @SuppressLint("ClickableViewAccessibility") // performAccessibilityAction does what the swipe does.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (shows == Shows.PLACE || shows == Shows.SCAN) return touchPlace(event)
        if (shows != Shows.PRINTS) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                moving?.cancel()
                downX = event.x - dx
                downY = event.y - dy
                held = true
                speed = VelocityTracker.obtain()
            }
            MotionEvent.ACTION_MOVE -> if (held) follow(event)
            MotionEvent.ACTION_UP -> if (held) {
                // A quick flick on a busy phone may be over before it was ever seen to move.
                follow(event)
                speed?.addMovement(event)
                speed?.computeCurrentVelocity(1000)
                val fast = speed?.yVelocity ?: 0f
                letGo()
                if (isSwipeUp(dx / dp, dy / dp, fast / dp, room.height() / dp)) fly(fast) else move(0f, 0f, 260)
            }
            // Two fingers are not a swipe, and when one of them lifts the other would make it jump.
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> if (held) {
                letGo()
                move(0f, 0f, 260)
            }
        }
        speed?.addMovement(event)
        return true
    }

    private fun follow(event: MotionEvent) {
        dx = event.x - downX
        // There is nowhere to go down there.
        dy = (event.y - downY).let { if (it > 0) it * 0.3f else it }
        invalidate()
    }

    private fun touchPlace(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) return placeBox().contains(event.x, event.y)
        if (event.actionMasked == MotionEvent.ACTION_UP && placeBox().contains(event.x, event.y)) onPlaceTouched()
        return true
    }

    private fun letGo() {
        held = false
        speed?.recycle()
        speed = null
    }

    private fun fly(fast: Float) {
        performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        // As fast as the finger was, within reason.
        val far = room.bottom + height * 0.2f
        val long = (far / max(abs(fast), 1f) * 1000 * 1.6f).toLong().coerceIn(170, 340)
        move(dx * 2.2f, -far, long) {
            show(Shows.SENDING)
        }
        onSwiped()
    }

    // For those who cannot swipe, or cannot see that there is something to swipe.
    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        if (shows == Shows.PRINTS) info.addAction(AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, context.getString(R.string.lying_action)))
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
        if (action != AccessibilityNodeInfo.ACTION_CLICK || shows != Shows.PRINTS) return super.performAccessibilityAction(action, arguments)
        fly(0f)
        return true
    }

    // ---- Drawing -------------------------------------------------------------------------

    override fun onDraw(canvas: Canvas) {
        if (room.height() < 60 * dp) return
        when (shows) {
            Shows.NOTHING -> {}
            Shows.SCAN -> drawScan(canvas)
            Shows.PLACE -> drawPlace(canvas)
            Shows.PRINTS -> drawPrints(canvas)
            Shows.SENDING -> arrows(canvas, room.centerY() + 40 * dp, beat, 1f)
            Shows.SENT -> drawTick(canvas)
        }
    }

    private fun placeBox(): RectF {
        val high = min(room.height() * 0.78f, room.width() * 0.8f)
        val wide = high * 0.8f
        box.set(room.centerX() - wide / 2, room.centerY() - high / 2, room.centerX() + wide / 2, room.centerY() + high / 2)
        return box
    }

    /** The four corners a camera looks through, and the light that runs over the code. */
    private fun drawScan(canvas: Canvas) {
        val half = min(room.height() * 0.3f, room.width() * 0.29f)
        val (x, y) = room.centerX() to room.centerY()
        val arm = half * 0.42f
        line.color = context.getColor(R.color.paper)
        line.strokeWidth = 7 * dp
        path.rewind()
        for ((right, down) in listOf(-1 to -1, 1 to -1, 1 to 1, -1 to 1)) {
            path.moveTo(x + right * half, y + down * (half - arm))
            path.lineTo(x + right * half, y + down * half)
            path.lineTo(x + right * (half - arm), y + down * half)
        }
        canvas.drawPath(path, line)
        line.color = context.getColor(R.color.sleeve)
        canvas.drawLine(x - half * 0.66f, y, x + half * 0.66f, y, line)
    }

    private fun drawPlace(canvas: Canvas) {
        val at = placeBox()
        canvas.save()
        canvas.rotate(-3f, at.centerX(), at.centerY())
        line.color = context.getColor(R.color.paper)
        line.alpha = 150
        line.strokeWidth = 2.5f * dp
        line.pathEffect = dashes
        canvas.drawRoundRect(at, 6 * dp, 6 * dp, line)
        line.pathEffect = null
        line.alpha = 255
        line.strokeWidth = 5 * dp
        val arm = 17 * dp
        canvas.drawLine(at.centerX() - arm, at.centerY(), at.centerX() + arm, at.centerY(), line)
        canvas.drawLine(at.centerX(), at.centerY() - arm, at.centerX(), at.centerY() + arm, line)
        canvas.restore()
    }

    private fun drawPrints(canvas: Canvas) {
        val resting = !held && dx == 0f && dy == 0f
        // Up a little and back, in the first part of each round.
        val nudge = if (resting && beat < 0.36f) sin(beat / 0.36f * PI).toFloat() else 0f
        val space = 74 * dp
        val (wide, high) = room.width() * 0.8f to max(room.height() - space - 18 * dp, 60 * dp)
        val middle = room.top + space + high / 2
        if (dy <= 0f) {
            val fade = if (held) min(1f, 0.75f + abs(dy) / (90 * dp)) else 0.85f + 0.15f * nudge
            arrows(canvas, room.top + 50 * dp, if (resting) min(beat / 0.36f, 1f) else 0.5f, fade * max(0f, 1f - max(0f, -dy - 60 * dp) / (120 * dp)))
        }
        prints.forEachIndexed { i, print ->
            val order = prints.size - 1 - i
            val h = min(high, wide / print.ratio) * (if (prints.size > 1) 0.9f else 1f)
            val w = h * print.ratio
            canvas.save()
            // The ones below follow a little behind.
            val follow = 1f - order * 0.07f
            canvas.translate(room.centerX() + dx * follow, middle + dy * follow - nudge * 20 * dp)
            canvas.rotate(-2f + order * 5.5f + (dx / max(width, 1)) * 16f)
            box.set(-w / 2, -h / 2, w / 2, h / 2)
            canvas.drawRect(box, paper)
            if (print.picture != null) {
                val edge = min(w, h) * 0.04f
                box.inset(edge, edge)
                canvas.drawBitmap(print.picture, null, box, photo)
            } else drawSheet(canvas, print, w, h)
            canvas.restore()
        }
    }

    /** What kind of file it is, as large as it will go, and its name. The same sheet as on the PC. */
    private fun drawSheet(canvas: Canvas, print: Print, w: Float, h: Float) {
        val (left, room) = -w / 2 + w * 0.085f to w * 0.83f
        words.typeface = bold
        words.color = context.getColor(R.color.table)
        words.textSize = 100f
        val size = min(100f * room / words.measureText(print.kind), w * 0.42f)
        words.textSize = size
        var y = -h / 2 + h * 0.076f + size * 0.74f
        canvas.drawText(print.kind, left, y, words)
        words.typeface = medium
        words.color = 0xFF101A4D.toInt()
        words.textSize = w * 0.069f
        y += h * 0.12f
        var rest = print.stem
        while (rest.isNotEmpty() && y < h / 2 - h * 0.06f) {
            val fits = words.breakText(rest, true, room, null).coerceAtLeast(1)
            canvas.drawText(rest, 0, fits, left, y, words)
            rest = rest.substring(fits)
            y += words.textSize * 1.22f
        }
    }

    /** Three arrows, the way it goes. A light runs up them. */
    private fun arrows(canvas: Canvas, bottom: Float, t: Float, strength: Float) {
        if (strength <= 0f) return
        line.color = context.getColor(R.color.sleeve)
        line.strokeWidth = 4.5f * dp
        val x = room.centerX()
        for (i in 0..2) {
            val lit = max(0f, 1f - abs(t * 4f - 0.5f - i) / 1.3f)
            line.alpha = ((0.5f + 0.5f * lit) * strength * 255).toInt().coerceIn(0, 255)
            val y = bottom - i * 14 * dp
            path.rewind()
            path.moveTo(x - 15 * dp, y)
            path.lineTo(x, y - 11 * dp)
            path.lineTo(x + 15 * dp, y)
            canvas.drawPath(path, line)
        }
        line.alpha = 255
    }

    private fun drawTick(canvas: Canvas) {
        val t = if (ValueAnimator.areAnimatorsEnabled()) beat else 1f
        val size = min(room.height() * 0.34f, 74 * dp)
        val (x, y) = room.centerX() to room.centerY()
        line.color = context.getColor(R.color.sleeve)
        line.strokeWidth = 13 * dp
        path.rewind()
        path.moveTo(x - size, y + size * 0.05f)
        val first = min(t / 0.4f, 1f)
        path.lineTo(x - size + size * 0.68f * first, y + size * 0.05f + size * 0.65f * first)
        if (t > 0.4f) {
            val second = (t - 0.4f) / 0.6f
            path.lineTo(x - size * 0.32f + size * 1.32f * second, y + size * 0.7f - size * 1.4f * second)
        }
        canvas.drawPath(path, line)
    }
}
