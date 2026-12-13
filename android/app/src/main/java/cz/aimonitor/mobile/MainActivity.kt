package cz.aimonitor.mobile

import android.app.Application
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MonitorModel(application: Application) : AndroidViewModel(application) {
    val monitor = Monitor(SecureStore(application))
    val lock = AppLock(SystemClock::elapsedRealtime)
}

class MainActivity : ComponentActivity() {
    private val model: MonitorModel by viewModels()
    private var locked by mutableStateOf(false)
    private var deviceSecure by mutableStateOf(false)
    private var prompting: CancellationSignal? = null
    private var askedSinceStart = false

    // Android 8–10: potvrzení zámku obrazovky samostatnou obrazovkou systému.
    private val confirm = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        prompting = null
        if (it.resultCode == RESULT_OK) unlocked()
    }

    private val keyguard get() = getSystemService(KeyguardManager::class.java)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val monitor = model.monitor
        setContent {
            val state by monitor.state.collectAsState()
            App(
                state = state,
                // Bez zámku obrazovky nelze uložený přehled ochránit, proto se ani nepáruje.
                onPair = { address, token ->
                    if (keyguard.isDeviceSecure) monitor.pair(address, token) else tr("Set up a screen lock (PIN or fingerprint) on your phone first.", "Nejdřív v telefonu nastavte zámek obrazovky (PIN nebo otisk).")
                },
                onUnpair = monitor::unpair,
                onRefresh = monitor::refresh,
                onSecure = ::secure,
                locked = locked,
                deviceSecure = deviceSecure,
                onUnlock = ::askUnlock,
            )
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // Dokud je zamčeno, nic se nestahuje.
                snapshotFlow { locked }.collectLatest { if (!it) monitor.poll() }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        checkLock()
        askedSinceStart = false
    }

    override fun onResume() {
        super.onResume()
        checkLock()
        if (locked && deviceSecure && !askedSinceStart) askUnlock()
    }

    private fun checkLock() {
        deviceSecure = keyguard.isDeviceSecure
        model.lock.returned(model.monitor.state.value.paired, deviceSecure)
        locked = model.lock.locked
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) model.lock.left()
    }

    override fun onDestroy() {
        prompting?.cancel()
        super.onDestroy()
    }

    private fun askUnlock() {
        if (prompting != null || !keyguard.isDeviceSecure) return
        askedSinceStart = true
        val signal = CancellationSignal()
        prompting = signal
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricPrompt.Builder(this)
                .setTitle(tr("Unlock AI MONITOR", "Odemknout AI MONITOR"))
                .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
                .build()
                .authenticate(
                    signal, mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            prompting = null
                            unlocked()
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                            prompting = null
                        }
                    },
                )
        } else {
            @Suppress("DEPRECATION")
            val intent = keyguard.createConfirmDeviceCredentialIntent(tr("Unlock AI MONITOR", "Odemknout AI MONITOR"), null)
            // Bez potvrzovacího dialogu systému zůstane zamčeno.
            if (intent != null) confirm.launch(intent) else prompting = null
        }
    }

    private fun unlocked() {
        model.lock.unlocked()
        locked = false
    }

    /** Obrazovky s názvy projektů nejdou vyfotit a nejsou v náhledu aplikací. */
    private fun secure(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}
