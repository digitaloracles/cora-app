package space.usecora.android

import android.content.Intent
import space.usecora.android.state.SpacesViewModel

internal object DebugIntentHooks {
    fun demoLocaleTag(intent: Intent?): String? = null
    fun isDemoIntent(intent: Intent?): Boolean = false
    fun apply(intent: Intent?, viewModel: SpacesViewModel) = Unit
}
