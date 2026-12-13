package cz.aimonitor.mobile

const val LOCK_AFTER_MS = 5 * 60_000L

/**
 * Zámek aplikace: po spuštění a po [LOCK_AFTER_MS] mimo aplikaci.
 * [clock] musí být monotónní, aby zámek nešel obejít změnou času v telefonu.
 */
class AppLock(private val clock: () -> Long) {
    var locked = true
        private set
    private var leftAt: Long? = null

    fun left() {
        if (!locked) leftAt = clock()
    }

    fun returned() {
        val since = leftAt ?: return
        leftAt = null
        if (clock() - since >= LOCK_AFTER_MS) locked = true
    }

    fun unlocked() {
        locked = false
        leftAt = null
    }
}
