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

    /** Při každém návratu do aplikace. Bez spárování není co chránit; bez zámku telefonu je vždy zamčeno. */
    fun returned(paired: Boolean, deviceSecure: Boolean) {
        if (!paired) return unlocked()
        if (!deviceSecure) {
            locked = true
            leftAt = null
            return
        }
        val since = leftAt ?: return
        leftAt = null
        if (clock() - since >= LOCK_AFTER_MS) locked = true
    }

    fun unlocked() {
        locked = false
        leftAt = null
    }
}
