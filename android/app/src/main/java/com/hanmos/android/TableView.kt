package com.hanmos.android

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Camera
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.util.AttributeSet
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** A file as something to hold: a photo with a white edge, or a sheet of paper with its kind on it, or the words themselves. */
class Print(val picture: Bitmap?, name: String, /** Of something copied. Empty: it is there, and nobody's business. */ val text: String? = null) {
    val kind = if (text != null) name.uppercase() else splitName(name).second.drop(1).take(5).uppercase().ifEmpty { "FILE" }
    val stem = if (text != null) "" else splitName(name).first
    /** How the text is broken into lines, and how large. Worked out when it is first drawn. */
    var lines: Pair<Float, List<String>>? = null
    val ratio = if (picture != null) (picture.width.toFloat() / picture.height).coerceIn(0.4f, 2.5f) else 900f / 1180f
}

/**
 * The blue table, with the prints lying on it. Swiping them off the top sends
 * them. It knows nothing of files or of the PC: it only says that it happened.
 *
 * What is true changes at once, and what is drawn follows: [step] moves everything
 * on by one frame and [onDraw] shows where it is. With animations turned off in
 * the phone's settings everything is simply where it ends up.
 */
class TableView(context: Context, attributes: AttributeSet?) : View(context, attributes) {
    enum class Shows { NOTHING, SCAN, SEARCH, PC, PLACE, PRINTS, SENDING, SENT }

    /** One thing to look at, and for how long it has been there. */
    private class Scene(val shows: Shows, /** It was there already. */ val goesOn: Boolean = false) {
        var age = 0f
        /** Since it was no longer wanted. */
        var leaving = 0f
        val size = Spring(210f, 17f).apply { to = 1f }
    }

    var onSwiped: () -> Unit = {}
    var onPlaceTouched: () -> Unit = {}
    /** The finger has gone far enough: letting go now sends it. Or it has come back again. */
    var onArmed: (Boolean) -> Unit = {}

    private var scene = Scene(Shows.NOTHING)
    /** The one before, on its way out. */
    private var old: Scene? = null
    val shows get() = scene.shows

    /** The free part of the screen, between the name of the PC and the words. */
    private val room = RectF()
    private val floor = Spring(240f, 31f)

    private val dp = resources.displayMetrics.density
    private val table = context.getColor(R.color.table)
    private val deep = context.getColor(R.color.deep)
    private val ink = context.getColor(R.color.ink)
    private val sleeve = context.getColor(R.color.sleeve)
    private val white = context.getColor(R.color.paper)
    private val scrapColours = intArrayOf(white, white, sleeve, sleeve, 0xFF8FA2FF.toInt())

    private val bold: Typeface = resources.getFont(R.font.familjen).let { Typeface.create(it, 700, false) }
    private val medium: Typeface = resources.getFont(R.font.familjen)
    private val photo = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val words = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shade = Paint(Paint.FILTER_BITMAP_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    /** Both one by one, and stretched to where they are needed. White, because yellow on blue is mud. */
    private val light = Paint().apply { shader = RadialGradient(0f, 0f, 1f, white, white and 0xFFFFFF, Shader.TileMode.CLAMP) }
    private val beamLight = Paint().apply { shader = LinearGradient(0f, 0f, 0f, 1f, white and 0xFFFFFF or 0x59000000, white and 0xFFFFFF, Shader.TileMode.CLAMP) }
    /** Blurred once, not in every frame. The sheet itself is the middle [SHADOW_IN] of [SHADOW_ALL]. */
    private val shadow: Bitmap = Bitmap.createBitmap(SHADOW_ALL, SHADOW_ALL, Bitmap.Config.ALPHA_8).also {
        val edge = (SHADOW_ALL - SHADOW_IN) / 2f
        Canvas(it).drawRect(edge, edge, SHADOW_ALL - edge, SHADOW_ALL - edge, Paint().apply { maskFilter = BlurMaskFilter(7f, BlurMaskFilter.Blur.NORMAL) })
    }
    private val path = Path()
    private val box = RectF()
    private val camera = Camera().apply { setLocation(0f, 0f, -9f * resources.displayMetrics.density) }
    private val matrix = Matrix()

    fun setRoom(top: Float, bottom: Float) {
        room.set(0f, top, width.toFloat(), bottom)
        floor.to = bottom
        // The words below are of different lengths. What lies here glides along, and does not jump.
        if (still || floor.at == 0f) floor.snap(bottom)
        wake()
    }

    // ---- What lies on it ---------------------------------------------------------------

    fun clear() = show(Shows.NOTHING)

    /** Looking for the code on the PC. */
    fun scan() = show(Shows.SCAN)

    /** Is the PC there? [number]: it is, and shows this one too. */
    fun search(number: String = "") {
        sought = number
        level.snap(0f)
        pcAway.snap(0f)
        show(Shows.SEARCH)
    }

    private var sought = ""

    /** What is on the PC's screen: nothing, a photo from here, or that all is well. */
    enum class Screen { EMPTY, PHOTO, WELL }

    fun pc(with: Screen) {
        onScreen = with
        level.snap(0f)
        pcAway.snap(0f)
        show(Shows.PC)
    }

    private var onScreen = Screen.EMPTY

    /** An empty place, waiting for something to be put there. */
    fun place() = show(Shows.PLACE)

    /** They come up from below, where the thumb is, one after the other. */
    fun lay(those: List<Print>) {
        cards = those.take(3).mapIndexed { i, print -> Card(print, i) }
        cards.forEach {
            it.y.from(height * 0.75f)
            it.turn.from(it.rest + if (it.order % 2 == 0) 14f else -14f)
            it.wait = (cards.size - 1 - it.order) * 0.07f
        }
        show(Shows.PRINTS)
    }

    /** They have left already: the app was closed and is opened again in the middle of it. */
    fun onTheirWay(those: List<Print>) {
        cards = those.take(3).mapIndexed { i, print -> Card(print, i) }
        gone = emptyList()
        level.snap(0f)
        pcAway.snap(0f)
        pcSize.snap(1f)
        show(Shows.SENDING)
    }

    /** It did not get through, so they come back down from where they went. [upset]: not because someone asked for it. */
    fun comeBack(upset: Boolean) {
        cards = cards.map { Card(it.print, it.order) }
        cards.forEach {
            it.y.from(-height * 0.9f)
            it.turn.from(it.rest - 10f)
            it.wait = (cards.size - 1 - it.order) * 0.06f
            if (upset) it.shake = 1f
        }
        show(Shows.PRINTS)
        if (upset) feel(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS)
    }

    /** How much of it is there, from 0 to 1. Less than 0: nobody knows. */
    fun progress(part: Float) {
        known = part >= 0f
        level.to = if (known) part.coerceAtMost(1f) else 0.5f
        if (still) refresh()
    }

    /** It is there. */
    fun sent() {
        level.to = 1f
        pcSize.speed = 5.5f
        gone = emptyList()
        show(Shows.SENT)
        if (!still) {
            val pc = pcBox()
            scraps.burst(pc.centerX() / dp, (pc.centerY() + pcAway.at) / dp, pc.width() / dp * 0.6f, 90, 1350f, scrapColours)
        }
        feel(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
    }

    private fun show(what: Shows) {
        letGo()
        val before = scene
        // What goes on in the next one does not have to leave first.
        val goesOn = before.shows == what || (before.shows == Shows.SENDING && what == Shows.SENT)
        scene = Scene(what, goesOn)
        old = if (still || goesOn || before.shows == Shows.NOTHING) null else before
        beat = 0f
        refresh()
    }

    private fun feel(what: Int) = performHapticFeedback(what)

    // ---- Time ----------------------------------------------------------------------------

    /** Off in the phone's settings means off here too. */
    private val still get() = !ValueAnimator.areAnimatorsEnabled()
    private var seen = false
    private var ticking = false
    private var last = 0L
    private val tick = Choreographer.FrameCallback(::frame)

    private fun frame(nanos: Long) {
        ticking = false
        if (last != 0L) step(((nanos - last) / 1e9f).coerceIn(0f, LONGEST))
        last = nanos
        // Turned off meanwhile, by a battery that runs low.
        if (still) settle()
        invalidate()
        wake()
    }

    private fun wake() {
        if (ticking || !seen || still || !moves()) {
            if (!ticking) last = 0L
            return
        }
        ticking = true
        Choreographer.getInstance().postFrameCallback(tick)
    }

    /** Something has changed. */
    private fun refresh() {
        if (still) settle()
        invalidate()
        wake()
    }

    /** Whether there is anything to draw another frame for. A phone in a pocket has no use for it. */
    private fun moves(): Boolean = when {
        opening != null || old != null || !scraps.none || !floor.rests(0.5f) -> true
        scene.shows == Shows.NOTHING -> false
        scene.shows == Shows.SENT -> scene.age < 2f
        scene.shows == Shows.PC -> scene.age < 1f
        else -> true
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        seen = isVisible
        if (seen) return refresh()
        Choreographer.getInstance().removeFrameCallback(tick)
        ticking = false
    }

    /** Straight to where all of it ends up. */
    private fun settle() {
        old = null
        opening?.end()
        scraps.clear()
        gone = emptyList()
        scene.size.snap(1f)
        for (one in listOf(level, pcAway, pcSize, floor, lift)) one.snap(one.to)
        cards.forEach { it.settle() }
        glow = 0f
        scene.age = 10f
        makeWay(1f)
    }

    private fun step(seconds: Float) {
        floor.step(seconds)
        room.bottom = floor.at
        scraps.step(seconds)
        old?.let {
            it.leaving += seconds
            if (it.leaving > LEAVING) old = null
        }
        opening?.let { if (!it.step(seconds)) return }
        scene.age += seconds
        scene.size.step(seconds)
        beat += seconds
        lift.to = if (held) 1f else 0f
        lift.step(seconds)
        press.to = if (pressed) 1f else 0f
        press.step(seconds)
        when (scene.shows) {
            Shows.SCAN -> stepScan(seconds)
            Shows.PRINTS -> stepPrints(seconds)
            Shows.SENDING, Shows.SENT -> stepSending(seconds)
            else -> {}
        }
        makeWay(seconds)
        val wanted = if (held) 0.75f * (-dy / (room.height() * FAR)).coerceIn(0f, 1f) else 0f
        glow += (wanted - glow) * (1 - exp(-seconds * if (wanted > glow) 24 else 5))
    }

    // ---- The swipe -----------------------------------------------------------------------

    /** Where the finger has moved them to from where they lie. */
    private var dx = 0f
    private var dy = 0f
    private var downX = 0f
    private var downY = 0f
    /** How far the print still is from the finger that caught it. */
    private var behind = 0f
    private var held = false
    private var armed = false
    private var pressed = false
    private var speed: VelocityTracker? = null

    @SuppressLint("ClickableViewAccessibility") // performAccessibilityAction does what the swipe does.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (shows == Shows.PLACE || shows == Shows.SCAN) return touchPlace(event)
        if (shows != Shows.PRINTS) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                cards.forEach { it.wait = 0f }
                dx = cards[0].x.at
                // Still on its way up from below? It counts as lying there already, or a quick swipe would fall short.
                dy = min(cards[0].y.at, 0f)
                behind = cards[0].y.at - dy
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
                val (across, fast) = (speed?.xVelocity ?: 0f) to (speed?.yVelocity ?: 0f)
                if (isSwipeUp(dx / dp, dy / dp, fast / dp, room.height() / dp)) fly(across, fast) else drop(across, fast)
            }
            // Two fingers are not a swipe, and when one of them lifts the other would make it jump.
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> if (held) drop(0f, 0f)
        }
        speed?.addMovement(event)
        return true
    }

    private fun follow(event: MotionEvent) {
        dx = event.x - downX
        // There is nowhere to go down there.
        dy = (event.y - downY).let { if (it > 0) it * HEAVY else it }
        val far = isSwipeUp(dx / dp, dy / dp, 0f, room.height() / dp)
        if (far != armed) {
            armed = far
            feel(HapticFeedbackConstants.CLOCK_TICK)
            onArmed(far)
        }
        refresh()
    }

    /** What is written at the top. White on a white print it could not be read, so it makes way. */
    var header: View? = null

    private fun makeWay(seconds: Float) {
        val covered = when (scene.shows) {
            Shows.PRINTS -> cards.isNotEmpty() && cards[0].y.at < -62 * dp
            Shows.SENDING, Shows.SENT -> gone.isNotEmpty() || pcAway.at < -90 * dp
            else -> false
        }
        val it = header ?: return
        it.alpha += ((if (covered) 0f else 1f) - it.alpha) * (1 - exp(-seconds * 16))
    }

    /** Back to where they lay, with the speed the finger gave them. */
    private fun drop(across: Float, fast: Float) {
        letGo()
        cards[0].x.speed = across.coerceIn(-2500 * dp, 2500 * dp)
        cards[0].y.speed = fast.coerceIn(-2500 * dp, 2500 * dp)
        beat = 0f
        refresh()
    }

    private fun touchPlace(event: MotionEvent): Boolean {
        val inside = placeBox().contains(event.x, event.y)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> pressed = inside
            MotionEvent.ACTION_MOVE -> pressed = pressed && inside
            MotionEvent.ACTION_UP -> {
                val meant = pressed
                pressed = false
                if (meant) onPlaceTouched()
            }
            MotionEvent.ACTION_CANCEL -> pressed = false
        }
        return pressed || event.actionMasked != MotionEvent.ACTION_DOWN
    }

    private fun letGo() {
        val was = armed
        held = false
        armed = false
        pressed = false
        speed?.recycle()
        speed = null
        if (was) onArmed(false)
    }

    private fun fly(across: Float, fast: Float) {
        letGo()
        feel(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.GESTURE_END else HapticFeedbackConstants.VIRTUAL_KEY)
        gone = cards
        gone.forEach {
            // As fast as the finger was, within reason.
            it.x.speed = across.coerceIn(-900 * dp, 900 * dp)
            it.y.speed = fast.coerceIn(-4200 * dp, -1300 * dp)
            it.wait = it.order * 0.055f
        }
        level.snap(0f)
        pcAway.snap(0f)
        pcAway.from(-room.bottom)
        pcSize.snap(1f)
        show(Shows.SENDING)
        old = null
        onSwiped()
    }

    // For those who cannot swipe, or cannot see that there is something to swipe.
    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        if (shows == Shows.PRINTS) info.addAction(AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, context.getString(R.string.lying_action)))
        if (shows == Shows.SENDING && known) {
            info.className = "android.widget.ProgressBar"
            @Suppress("DEPRECATION")
            info.rangeInfo = AccessibilityNodeInfo.RangeInfo.obtain(AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_PERCENT, 0f, 100f, level.to * 100)
        }
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
        if (action != AccessibilityNodeInfo.ACTION_CLICK || shows != Shows.PRINTS) return super.performAccessibilityAction(action, arguments)
        fly(0f, 0f)
        return true
    }

    // ---- Drawing -------------------------------------------------------------------------

    override fun onDraw(canvas: Canvas) {
        if (room.height() < 60 * dp) return
        drawGlow(canvas)
        old?.let {
            val t = it.leaving / LEAVING
            // The prints are taken off the table. The rest makes way.
            canvas.translate(0f, (if (it.shows == Shows.PRINTS) 90 else -26) * dp * t * t)
            faded(canvas, 1 - t) { draw(canvas, it) }
            canvas.translate(0f, (if (it.shows == Shows.PRINTS) -90 else 26) * dp * t * t)
        }
        if (opening?.covers != true) faded(canvas, if (scene.goesOn || scene.shows == Shows.PRINTS || scene.shows == Shows.SENDING) 1f else scene.age / 0.16f) { draw(canvas, scene) }
        scraps.draw(canvas, fill, dp)
        opening?.draw(canvas)
    }

    private inline fun faded(canvas: Canvas, strength: Float, draw: () -> Unit) {
        if (strength <= 0f) return
        if (strength >= 1f) return draw()
        val layer = canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), (strength * 255).toInt())
        draw()
        canvas.restoreToCount(layer)
    }

    private fun draw(canvas: Canvas, one: Scene) = when (one.shows) {
        Shows.NOTHING -> {}
        Shows.SCAN -> drawScan(canvas, one)
        Shows.SEARCH -> drawSearch(canvas, one)
        Shows.PC -> drawStandingPc(canvas, one)
        Shows.PLACE -> drawPlace(canvas, one)
        Shows.PRINTS -> drawPrints(canvas)
        Shows.SENDING -> drawSending(canvas, one)
        Shows.SENT -> drawSent(canvas, one)
    }

    /** From above, where the PC is: the further it is pushed, the brighter. */
    private var glow = 0f

    private fun drawGlow(canvas: Canvas) {
        if (glow < 0.01f) return
        canvas.save()
        canvas.translate(width / 2f + dx * 0.4f, -20 * dp)
        canvas.scale(width * 0.85f, (120 + 210 * glow) * dp)
        light.alpha = (glow * 190).toInt().coerceAtMost(255)
        canvas.drawCircle(0f, 0f, 1f, light)
        canvas.restore()
    }

    // ---- Looking for the code ---------------------------------------------------------------

    /** How bright each piece of the code still is since the light went over it. */
    private val pieces = FloatArray(PIECES * PIECES)
    private fun beamAt(age: Float) = -cos(age * 2.1f)

    private fun stepScan(seconds: Float) {
        val beam = beamAt(scene.age) * 0.8f
        val dim = exp(-seconds * 1.9f)
        for (i in pieces.indices) {
            pieces[i] *= dim
            val y = (i / PIECES + 0.5f) / PIECES * 1.44f - 0.72f
            if (abs(y - beam) < 0.08f) pieces[i] = 1f
        }
    }

    /** Nothing that can be read, but it looks like one: three blocks in the corners, and any pattern between them. */
    private fun inCode(x: Int, y: Int): Boolean {
        val (nearX, nearY) = min(x, PIECES - 1 - x) to min(y, PIECES - 1 - y)
        val corner = nearX < 4 && nearY < 4 && !(x > PIECES / 2 && y > PIECES / 2)
        return if (corner) nearX < 3 && nearY < 3 else (x * x * 31 + y * y * 17 + x * y * 13 + x * 7 + y * 3) % 11 < 5
    }

    /** The four corners a camera looks through, and the light that runs over the code and brings it out. */
    private fun drawScan(canvas: Canvas, one: Scene) {
        val open = one.size.at * (1 + 0.018f * sin(one.age * 2.6f)) * (1 - 0.05f * press.at)
        val half = min(room.height() * 0.3f, room.width() * 0.29f)
        val arm = half * 0.42f
        canvas.save()
        canvas.translate(room.centerX(), room.centerY())
        val cell = half * 1.44f / PIECES
        fill.color = white
        for (i in pieces.indices) {
            if (!inCode(i % PIECES, i / PIECES)) continue
            val lit = if (still) 0.4f else pieces[i]
            fill.alpha = (22 + 200 * lit).toInt()
            val (x, y) = (i % PIECES) * cell - half * 0.72f to (i / PIECES) * cell - half * 0.72f
            val edge = cell * (0.16f - 0.07f * lit)
            canvas.drawRoundRect(x + edge, y + edge, x + cell - edge, y + cell - edge, cell * 0.16f, cell * 0.16f, fill)
        }
        line.color = white
        line.strokeWidth = 7 * dp
        path.rewind()
        val out = half * open
        for ((right, down) in CORNERS) {
            path.moveTo(right * out, down * (out - arm))
            path.lineTo(right * out, down * out)
            path.lineTo(right * (out - arm), down * out)
        }
        canvas.drawPath(path, line)
        val y = if (still) 0f else beamAt(one.age) * half * 0.8f
        // Its light trails behind it.
        val way = if (still) 0f else sin(one.age * 2.1f)
        canvas.save()
        canvas.translate(0f, y)
        canvas.scale(1f, -way * half * 0.55f)
        if (abs(way) > 0.02f) canvas.drawRect(-half * 0.74f, 0f, half * 0.74f, 1f, beamLight)
        canvas.restore()
        line.color = sleeve
        canvas.drawLine(-half * 0.74f, y, half * 0.74f, y, line)
        canvas.restore()
    }

    // ---- An empty place -----------------------------------------------------------------------

    private val press = Spring(700f, 24f)

    private fun placeBox(): RectF {
        val high = min(room.height() * 0.78f, room.width() * 0.8f)
        val wide = high * 0.8f
        box.set(room.centerX() - wide / 2, room.centerY() - high / 2, room.centerX() + wide / 2, room.centerY() + high / 2)
        return box
    }

    private fun drawPlace(canvas: Canvas, one: Scene) {
        val at = placeBox()
        val size = (0.82f + 0.18f * one.size.at) * (1 - 0.06f * press.at)
        canvas.save()
        canvas.translate(at.centerX(), at.centerY() + sin(one.age * 1.7f) * 4 * dp)
        canvas.rotate(-3f + sin(one.age * 1.1f) * 0.7f)
        canvas.scale(size, size)
        at.offset(-at.centerX(), -at.centerY())
        line.color = white
        line.alpha = 160 + (60 * press.at).toInt()
        line.strokeWidth = 2.5f * dp
        line.pathEffect = DashPathEffect(floatArrayOf(10 * dp, 9 * dp), -one.age * 15 * dp)
        canvas.drawRoundRect(at, 6 * dp, 6 * dp, line)
        line.pathEffect = null
        line.alpha = 255
        line.strokeWidth = 5 * dp
        // The plus turns into place, and takes a breath now and then.
        canvas.rotate((1 - one.size.at) * -90)
        val arm = (17 + 2.5f * max(0f, sin(one.age * 2.6f))) * dp
        canvas.drawLine(-arm, 0f, arm, 0f, line)
        canvas.drawLine(0f, -arm, 0f, arm, line)
        canvas.restore()
    }

    // ---- The prints --------------------------------------------------------------------------

    /** One print with its own weight. The top one is in the hand, and the others come after it. */
    private inner class Card(val print: Print, val order: Int) {
        val rest = -2f + order * 5.5f
        val x = Spring(330f - order * 85f, 23f - order * 3f)
        val y = Spring(330f - order * 85f, 23f - order * 3f)
        val turn = Spring(230f - order * 40f, 17f - order * 2f, rest)
        /** Leaning back, away from the way it goes. */
        val lean = Spring(260f, 21f)
        /** Until it starts to move. */
        var wait = 0f
        var shake = 0f
        /** Where it ends, on the screen. */
        var bottom = 0f

        fun settle() {
            wait = 0f
            shake = 0f
            if (held) {
                x.snap(dx)
                y.snap(dy)
            } else {
                x.snap(0f)
                y.snap(0f)
            }
            turn.snap(rest)
            lean.snap(0f)
        }
    }

    private var cards: List<Card> = emptyList()
    private val lift = Spring(420f, 24f)
    /** Since they last showed how it is done. */
    private var beat = 0f

    private fun stepPrints(seconds: Float) {
        // A little hop now and then, and the arrows light up: this way.
        if (!held && beat > (if (scene.age < 3f) 1.3f else 2.7f)) {
            beat = 0f
            cards.forEach { it.y.speed = -(330 - 60 * it.order) * dp }
        }
        for (card in cards) {
            if (card.wait > 0f) {
                card.wait -= seconds
                continue
            }
            val before = card.y.at
            if (held && card.order == 0) {
                card.x.from(dx, card.x.speed)
                behind *= exp(-seconds * 16)
                card.y.from(dy + behind, card.y.speed)
            } else {
                card.x.to = if (held) dx else 0f
                card.y.to = if (held) dy else 0f
                card.x.step(seconds)
                card.y.step(seconds)
            }
            val fast = if (seconds > 0f) (card.y.at - before) / seconds / dp else 0f
            card.lean.to = (-fast * 0.016f).coerceIn(-20f, 20f)
            card.lean.step(seconds)
            card.turn.to = card.rest + card.x.at / max(width, 1) * 18f
            card.turn.step(seconds)
            card.shake = max(0f, card.shake - seconds / 0.75f)
        }
    }

    private fun drawPrints(canvas: Canvas) {
        val resting = !held && cards.all { abs(it.y.at) < 90 * dp }
        val light = if (still) 0.5f else beat / 0.8f
        val clear = 1f - (max(0f, -(cards.firstOrNull()?.y?.at ?: 0f) - 60 * dp) / (120 * dp)).coerceIn(0f, 1f)
        arrows(canvas, room.top + 50 * dp, if (resting) light else 0.5f, clear * min(1f, scene.age / 0.5f))
        for (card in cards.asReversed()) drawCard(canvas, card, 1f)
    }

    /** [stretch]: how much longer it looks, when it is too fast to be seen well. */
    private fun drawCard(canvas: Canvas, card: Card, stretch: Float) {
        val space = 74 * dp
        val (wide, high) = room.width() * 0.8f to max(room.height() - space - 18 * dp, 60 * dp)
        val h = min(high, wide / card.print.ratio) * if (cards.size > 1) 0.9f else 1f
        val w = h * card.print.ratio
        card.bottom = room.top + space + high / 2 + card.y.at + h / 2 * stretch
        canvas.save()
        canvas.translate(room.centerX() + card.x.at + sin(card.shake * 5 * PI.toFloat()) * card.shake * 17 * dp, room.top + space + high / 2 + card.y.at)
        canvas.rotate(card.turn.at)
        val size = 1f + 0.035f * lift.at + (if (armed) 0.015f else 0f)
        canvas.scale(size / stretch, size * stretch)
        lean(canvas, card.lean.at)
        box.set(-w / 2, -h / 2, w / 2, h / 2)
        drawShadow(canvas, 1f + lift.at)
        drawPrint(canvas, card.print)
        canvas.restore()
    }

    private fun lean(canvas: Canvas, degrees: Float) {
        if (abs(degrees) < 0.1f) return
        camera.save()
        camera.rotateX(degrees)
        camera.getMatrix(matrix)
        camera.restore()
        canvas.concat(matrix)
    }

    /** Under [box]. The higher it is held, the further away and the softer. */
    private fun drawShadow(canvas: Canvas, height: Float) {
        val (x, y) = box.width() * (SHADOW_ALL.toFloat() / SHADOW_IN - 1) / 2 to box.height() * (SHADOW_ALL.toFloat() / SHADOW_IN - 1) / 2
        shade.color = SHADOW
        shade.alpha = (150 / (0.6f + 0.4f * height)).toInt()
        canvas.save()
        canvas.translate(5 * dp * height, 9 * dp * height)
        canvas.drawBitmap(shadow, null, RectF(box.left - x, box.top - y, box.right + x, box.bottom + y), shade)
        canvas.restore()
    }

    /** Fills [box]. */
    private fun drawPrint(canvas: Canvas, print: Print) {
        fill.color = white
        canvas.drawRect(box, fill)
        if (!print.text.isNullOrBlank()) return drawWords(canvas, print, box.width(), box.height())
        if (print.picture == null) return drawSheet(canvas, print, box.width(), box.height())
        val edge = min(box.width(), box.height()) * 0.04f
        box.inset(edge, edge)
        canvas.drawBitmap(print.picture, null, box, photo)
        box.inset(-edge, -edge)
    }

    /** What kind of file it is, as large as it will go, and its name. The same sheet as on the PC. */
    private fun drawSheet(canvas: Canvas, print: Print, w: Float, h: Float) {
        val (left, room) = -w / 2 + w * 0.085f to w * 0.83f
        words.typeface = bold
        words.textAlign = Paint.Align.LEFT
        words.color = table
        words.textSize = 100f
        val size = min(100f * room / words.measureText(print.kind), w * 0.42f)
        words.textSize = size
        var y = -h / 2 + h * 0.076f + size * 0.74f
        canvas.drawText(print.kind, left, y, words)
        words.typeface = medium
        words.color = NAME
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

    /** A few words are large, and a long text is small and runs off the end. The same sheet as on the PC. */
    private fun drawWords(canvas: Canvas, print: Print, w: Float, h: Float) {
        val left = -w / 2 + w * 0.087f
        words.textAlign = Paint.Align.LEFT
        words.color = if (print.kind == "LINK") table else NAME
        val (size, lines) = print.lines ?: broken(print.text!!.trim(), h / w).also { print.lines = it }
        words.typeface = if (size > BOLD) bold else medium
        words.textSize = w * size
        lines.forEachIndexed { i, line -> canvas.drawText(line, left, -h / 2 + h * 0.066f + w * size * (0.78f + i * 1.2f), words) }
    }

    /** Once, for a sheet 1000 wide. Done again in every frame, the lines would dance while it grows. */
    private fun broken(text: String, ratio: Float): Pair<Float, List<String>> {
        for (size in WORDS) {
            words.typeface = if (size > BOLD) bold else medium
            words.textSize = 1000 * size
            val most = (ratio * 0.868f / (size * 1.2f)).toInt()
            val lines = linesOf(text, 827f, most + 1) { words.measureText(it) }
            if (lines.size <= most || size == WORDS.last()) return size to lines.take(most)
        }
        return WORDS.last() to emptyList()
    }

    /** Three arrows, the way it goes. A light runs up them. */
    private fun arrows(canvas: Canvas, bottom: Float, t: Float, strength: Float) {
        if (strength <= 0f) return
        line.strokeWidth = 5 * dp
        for (i in 0..2) {
            val lit = max(0f, 1f - abs(t * 4f - 0.5f - i) / 1.3f)
            val y = bottom - (i * 14 + lit * 5) * dp
            for ((colour, seen) in listOf(white to 0.3f, sleeve to lit)) {
                line.color = colour
                line.alpha = (seen * strength * 255).toInt().coerceIn(0, 255)
                chevron(canvas, room.centerX(), y, 15 * dp)
            }
        }
        line.alpha = 255
    }

    /** The one from the icon. */
    private fun chevron(canvas: Canvas, x: Float, y: Float, half: Float) {
        path.rewind()
        path.moveTo(x - half, y)
        path.lineTo(x, y - half * 0.94f)
        path.lineTo(x + half, y)
        canvas.drawPath(path, line)
    }

    // ---- On the way, and there -----------------------------------------------------------------

    /** The prints that were swiped, until they are out of sight. */
    private var gone: List<Card> = emptyList()
    private val scraps = Scraps()
    /** How full the PC is. */
    private val level = Spring(95f, 19f)
    private var known = true
    /** How far it is from its place: it comes in from above, where the prints went. */
    private val pcAway = Spring(150f, 16f)
    private val pcSize = Spring(330f, 13f, 1f)

    private fun stepSending(seconds: Float) {
        for (card in gone) {
            if (card.wait > 0f) {
                card.wait -= seconds
                continue
            }
            card.y.speed -= 5600 * dp * seconds
            card.y.from(card.y.at + card.y.speed * seconds, card.y.speed)
            card.x.from(card.x.at + card.x.speed * seconds, card.x.speed)
            card.lean.to = -14f
            card.lean.step(seconds)
            // Out at the top: that lights it up.
            if (card.y.at < -room.height() * 0.55f && card.shake == 0f) {
                card.shake = 0.0001f
                glow = 1f
            }
        }
        if (gone.all { it.y.at < -height * 2.2f }) gone = emptyList()
        if (scene.shows == Shows.SENT || scene.age > 0.12f) pcAway.step(seconds)
        // Every sheet that arrives gives it a push.
        val arrived = (scene.age / BETWEEN).toInt()
        if (scene.shows == Shows.SENDING && scene.age > 0.9f && arrived != ((scene.age - seconds) / BETWEEN).toInt()) pcSize.speed += 0.55f
        pcSize.step(seconds)
        level.step(seconds)
    }

    /** The screen of the PC, with its edge. */
    private fun pcBox(): RectF {
        val w = min(min(room.width() * 0.7f, room.height() * 0.92f), 330 * dp)
        val h = w * 0.64f
        val y = room.centerY() - h * 0.12f
        box.set(room.centerX() - w / 2, y - h / 2, room.centerX() + w / 2, y + h / 2)
        return box
    }

    private fun drawSending(canvas: Canvas, one: Scene) {
        if (!still) drawStream(canvas, one)
        gone.forEach { drawTrail(canvas, it) }
        drawPc(canvas, one, if (known) "${(level.at.coerceIn(0f, 1f) * 100).toInt()}%" else "")
        for (card in gone.asReversed()) drawCard(canvas, card, 1f + (-card.y.speed / dp / 26_000).coerceIn(0f, 0.22f))
    }

    /** Small ones, rising from the phone and in behind the PC. */
    private fun drawStream(canvas: Canvas, one: Scene) {
        val pc = pcBox()
        val (toY, middle) = pc.centerY() to pc.centerX()
        val fromY = room.bottom - 34 * dp
        for (i in 0 until STREAM) {
            val turns = (one.age - 0.35f) / (BETWEEN * STREAM) - i.toFloat() / STREAM
            if (turns < 0f) continue
            val t = turns % 1f
            val side = sin(i * 2.4f + turns.toInt() * 1.7f)
            val size = (1.05f - 0.4f * t) * ease(t, 0f, 0.16f)
            if (size <= 0f) continue
            val card = cards.getOrNull(i % max(1, cards.size)) ?: return
            canvas.save()
            canvas.translate(middle + side * 52 * dp * (1 - t * t), fromY + (toY - fromY) * t * (0.55f + 0.45f * t))
            canvas.rotate(side * 26 * (1 - t))
            val h = 58 * dp * size / max(1f, card.print.ratio)
            box.set(-h * card.print.ratio / 2, -h / 2, h * card.print.ratio / 2, h / 2)
            drawShadow(canvas, 0.35f)
            drawPrint(canvas, card.print)
            canvas.restore()
        }
    }

    /** What is left in the air behind it. */
    private fun drawTrail(canvas: Canvas, card: Card) {
        if (card.wait > 0f) return
        val long = (-card.y.speed * 0.1f).coerceAtMost(height * 0.6f)
        for (i in 0..4) {
            val x = room.centerX() + card.x.at + (i - 2) * room.width() * 0.13f + sin(i * 5.1f + card.order) * 9 * dp
            line.color = if (i % 2 == 0) sleeve else white
            line.alpha = 190 - card.order * 50
            line.strokeWidth = (if (i % 2 == 0) 5 else 3) * dp
            val top = card.bottom + ((i * 3) % 5 * 13 - 20) * dp
            canvas.drawLine(x, top, x, top + long * (0.55f + 0.45f * abs(sin(i * 3.7f + 1))), line)
        }
        line.alpha = 255
    }

    /** It fills up with what arrives. */
    private fun drawPc(canvas: Canvas, one: Scene, says: String) {
        val pc = pcBox()
        val (w, h) = pc.width() to pc.height()
        canvas.save()
        canvas.translate(pc.centerX(), pc.centerY() + pcAway.at + if (one.shows == Shows.SENT || one.shows == Shows.PC) 0f else sin(one.age * 2.2f) * 3 * dp)
        canvas.scale(pcSize.at, pcSize.at)
        // As in the icon: its shadow is a second one of it, lying below.
        canvas.save()
        canvas.translate(6 * dp, 9 * dp)
        drawCase(canvas, w, h, deep)
        canvas.restore()
        drawCase(canvas, w, h, white)

        val edge = w * 0.045f
        box.set(-w / 2 + edge, -h / 2 + edge, w / 2 - edge, h / 2 - edge)
        fill.color = deep
        path.rewind()
        path.addRoundRect(box, w * 0.03f, w * 0.03f, Path.Direction.CW)
        canvas.drawPath(path, fill)
        canvas.clipPath(path)
        val full = level.at.coerceIn(0f, 1f)
        say(canvas, says, h, white)
        if (full > 0.002f) {
            val rough = if (still) 0f else (4.5f + 40 * abs(pcSize.at - 1)) * dp * if (one.shows == Shows.SENT) max(0f, 1 - one.age * 2) else 1f
            path.rewind()
            path.moveTo(box.left, box.bottom + 1)
            for (i in 0..24) {
                val x = box.left + box.width() * i / 24
                val wave = sin(i * 0.42f + one.age * 5.2f) + 0.5f * sin(i * 0.8f - one.age * 3.4f)
                path.lineTo(x, box.bottom - (box.height() + 12 * dp) * full + wave * rough)
            }
            path.lineTo(box.right, box.bottom + 1)
            path.close()
            fill.color = sleeve
            canvas.drawPath(path, fill)
            canvas.clipPath(path)
            say(canvas, says, h, ink)
        }
        canvas.restore()
    }

    private fun drawCase(canvas: Canvas, w: Float, h: Float, colour: Int) {
        fill.color = colour
        canvas.drawRoundRect(-w / 2, -h / 2, w / 2, h / 2, w * 0.065f, w * 0.065f, fill)
        canvas.drawRect(-w * 0.075f, h / 2 - 1, w * 0.075f, h * 0.64f, fill)
        canvas.drawRoundRect(-w * 0.2f, h * 0.62f, w * 0.2f, h * 0.7f, h * 0.04f, h * 0.04f, fill)
    }

    private fun say(canvas: Canvas, text: String, h: Float, colour: Int) {
        if (text.isEmpty()) return
        words.typeface = bold
        words.textAlign = Paint.Align.CENTER
        words.color = colour
        words.textSize = h * 0.37f
        canvas.drawText(text, 0f, h * 0.13f, words)
    }

    /** The PC is there somewhere, and it is being called. */
    private fun drawSearch(canvas: Canvas, one: Scene) {
        val pc = pcBox()
        val (x, y, w) = Triple(pc.centerX(), pc.centerY(), pc.width())
        line.color = white
        line.strokeWidth = 3 * dp
        if (!still) for (i in 0..2) {
            val t = (one.age / 2.1f + i / 3f) % 1f
            line.alpha = (150 * (1 - t) * min(1f, t * 5)).toInt()
            canvas.drawCircle(x, y, w * (0.42f + 0.5f * t), line)
        }
        line.alpha = 255
        pcSize.snap(0.62f + 0.04f * sin(one.age * 5))
        drawPc(canvas, one, sought)
        if (sought.isEmpty()) for (i in 0..2) {
            fill.color = sleeve
            val hop = if (still) 0f else max(0f, sin(one.age * 6 - i * 0.9f))
            canvas.drawCircle(x + (i - 1) * 20 * dp, y - hop * 9 * dp, 5.5f * dp, fill)
        }
        pcSize.snap(1f)
    }

    private fun drawStandingPc(canvas: Canvas, one: Scene) {
        val pc = pcBox()
        // Read before it is drawn: that uses the same box.
        val (x, y) = pc.centerX() to pc.centerY()
        val (w, h) = pc.width() * 0.8f to pc.height() * 0.8f
        pcSize.snap(0.8f)
        drawPc(canvas, one, "")
        pcSize.snap(1f)
        canvas.save()
        canvas.translate(x, y)
        // It comes up a moment after the PC.
        val up = if (still) 1f else ease(one.age, 0.1f, 0.45f)
        when (onScreen) {
            Screen.EMPTY -> {}
            Screen.WELL -> {
                line.color = sleeve
                line.strokeWidth = w * 0.06f
                path.rewind()
                path.moveTo(-w * 0.13f, w * 0.01f)
                path.lineTo(-w * 0.04f, w * 0.1f)
                path.lineTo(w * 0.14f, -w * 0.09f)
                canvas.scale(up, up)
                canvas.drawPath(path, line)
            }
            Screen.PHOTO -> {
                val (half, high) = w * 0.2f to w * 0.15f
                // From below, and not before it is on the screen.
                canvas.clipRect(-w * 0.455f, -h / 2 + w * 0.045f, w * 0.455f, h / 2 - w * 0.045f)
                canvas.translate(0f, (1 - up) * h)
                fill.color = white
                canvas.drawRoundRect(-half, -high, half, high, w * 0.02f, w * 0.02f, fill)
                canvas.clipRect(-half + w * 0.02f, -high + w * 0.02f, half - w * 0.02f, high - w * 0.02f)
                fill.color = table
                canvas.drawPaint(fill)
                fill.color = sleeve
                canvas.drawCircle(w * 0.07f, -w * 0.05f, w * 0.032f, fill)
                fill.color = white
                path.rewind()
                path.moveTo(-w * 0.2f, w * 0.15f)
                path.lineTo(-w * 0.07f, -w * 0.03f)
                path.lineTo(w * 0.02f, w * 0.08f)
                path.lineTo(w * 0.07f, w * 0.03f)
                path.lineTo(w * 0.2f, w * 0.15f)
                path.close()
                canvas.drawPath(path, fill)
            }
        }
        canvas.restore()
    }

    private fun drawSent(canvas: Canvas, one: Scene) {
        val pc = pcBox()
        val (x, y, w) = Triple(pc.centerX(), pc.centerY() + pcAway.at, pc.width())
        // It goes round once, all the way out.
        val ring = one.age / 0.7f
        if (!still && ring < 1f) {
            val out = 1 - (1 - ring) * (1 - ring)
            line.color = white
            line.alpha = (200 * (1 - ring)).toInt()
            line.strokeWidth = (14 * (1 - ring) + 1) * dp
            canvas.drawCircle(x, y, w * (0.4f + 0.75f * out), line)
            line.alpha = 255
        }
        drawPc(canvas, one, "")
        val size = w * 0.15f
        line.color = ink
        line.strokeWidth = w * 0.055f
        path.rewind()
        path.moveTo(-size, size * 0.05f)
        val first = ease(one.age, 0.10f, 0.22f)
        if (first <= 0f) return
        path.lineTo(-size + size * 0.68f * first, size * 0.05f + size * 0.65f * first)
        val second = ease(one.age, 0.22f, 0.42f)
        if (second > 0f) path.lineTo(-size * 0.32f + size * 1.32f * second, size * 0.7f - size * 1.4f * second)
        canvas.save()
        canvas.translate(x, y)
        canvas.scale(pcSize.at, pcSize.at)
        canvas.drawPath(path, line)
        canvas.restore()
    }

    // ---- When the app opens ----------------------------------------------------------------------

    private var opening: Opening? = null

    /**
     * The mark from the icon does what it means, once, and then takes its place beside
     * the name, which is [seat]. Nobody has to wait for it: everything works meanwhile.
     * [held]: Android is still showing it, and [go] says when it has stopped.
     */
    fun open(seat: View, held: Boolean) {
        if (still) return
        seat.alpha = 0f
        opening = Opening(seat, held)
        refresh()
    }

    fun go() {
        opening?.held = false
    }

    private inner class Opening(private val seat: View, var held: Boolean) {
        private var age = 0f
        private var waited = 0f
        /** The rest of the table is still empty. */
        val covers get() = age < 0.42f

        /** Whether the rest may begin. */
        fun step(seconds: Float): Boolean {
            waited += seconds
            // If Android never says so, it was not showing anything.
            if (!held || waited > 0.7f) age += seconds
            if (age >= OPENING) end()
            return !covers
        }

        fun end() {
            seat.alpha = 1f
            opening = null
        }

        fun draw(canvas: Canvas) {
            // The unit is that of mark.xml. Android draws 108 of them 288 dp wide, in the middle of the screen.
            val go = ease(age, 0.42f, OPENING)
            val unit = (288f / 108 + (30f / 56 - 288f / 108) * go) * dp
            var (x, y) = seat.width / 2f to seat.height / 2f
            var one: View? = seat
            while (one != null && one !== rootView) {
                x += one.left
                y += one.top
                one = one.parent as? View
            }
            var (hereX, hereY) = 0f to 0f
            one = this@TableView
            while (one != null && one !== rootView) {
                hereX += one.left
                hereY += one.top
                one = one.parent as? View
            }
            val (fromX, fromY) = width / 2f to height / 2f
            canvas.save()
            canvas.translate(fromX + (x - hereX - fromX) * go, fromY + (y - hereY - fromY) * (go * go * 0.5f + go * 0.5f))
            canvas.scale(unit, unit)
            // Down a little to take a run, up and beyond, and back.
            val hop = 4 * ease(age, 0.02f, 0.13f) - 19 * ease(age, 0.13f, 0.25f) + 15 * ease(age, 0.27f, 0.42f)
            val flat = 1 - ease(age, 0.42f, 0.55f)
            if (flat > 0f) {
                canvas.translate(3.2f, 4.6f)
                line.color = deep
                line.alpha = (255 * flat).toInt()
                mark(canvas, hop, line.color, line.color, line.alpha)
                canvas.translate(-3.2f, -4.6f)
            }
            mark(canvas, hop, white, sleeve, 255)
            canvas.restore()
            line.alpha = 255
        }

        private fun mark(canvas: Canvas, hop: Float, bars: Int, swipe: Int, alpha: Int) {
            line.strokeWidth = 11f
            line.color = bars
            line.alpha = alpha
            canvas.drawLine(-17f, -19f, -17f, 19f, line)
            canvas.drawLine(17f, -19f, 17f, 19f, line)
            line.color = swipe
            line.alpha = alpha
            chevron(canvas, 0f, 6f + hop, 17f)
        }
    }

    private companion object {
        /** Pulling down is hard work. */
        const val HEAVY = 0.3f
        const val LEAVING = 0.2f
        const val OPENING = 0.84f
        const val PIECES = 13
        const val STREAM = 4
        /** Seconds from one sheet to the next. */
        const val BETWEEN = 0.34f
        const val SHADOW_ALL = 128
        const val SHADOW_IN = 104
        const val SHADOW = 0xFF070D33.toInt()
        const val NAME = 0xFF101A4D.toInt()
        /** Sizes for a text, in widths of the sheet. */
        val WORDS = floatArrayOf(0.147f, 0.116f, 0.091f, 0.071f, 0.058f, 0.049f)
        const val BOLD = 0.08f
        val CORNERS = listOf(-1 to -1, 1 to -1, 1 to 1, -1 to 1)
    }
}
