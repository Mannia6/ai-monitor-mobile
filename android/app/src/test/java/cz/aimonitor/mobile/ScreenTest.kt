package cz.aimonitor.mobile

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant
import java.util.Locale

/** Vykreslí každou obrazovku se vzorkem brány do build/screens pro vizuální kontrolu. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w393dp-h851dp-xhdpi")
class ScreenTest {
    private fun shot(name: String, state: UiState, tab: Int = 0, locked: Boolean = false) {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val now = state.contactAt ?: 0
        activity.setContent { App(state, { _, _ -> null }, {}, {}, {}, initialTab = tab, fixedNow = now, locked = locked) }
        shadowOf(Looper.getMainLooper()).idle()
        val view = activity.findViewById<View>(android.R.id.content)
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val directory = File("build/screens").apply { mkdirs() }
        File(directory, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun screens() {
        val snapshot = Snapshot.parse(sample())
        val at = snapshot.generatedAt ?: Instant.now().toEpochMilli()
        val state = UiState(paired = true, address = "https://pc.example.ts.net", snapshot = snapshot, contactAt = at)
        shot("0-sparovani", UiState())
        TABS.forEachIndexed { index, _ -> shot("${index + 1}-zalozka", state, index) }
        shot("5-nedostupne", state.copy(problem = "PC nedostupné"))
        shot("6-zamceno", state, locked = true)
        val original = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag("cs-CZ"))
        try {
            shot("7-cesky", state)
        } finally {
            Locale.setDefault(original)
        }
    }
}
