package space.usecora.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Exact DESIGN.md semantic tokens
val LevelNormal = Color(0xFF22C55E)
val LevelWarning = Color(0xFFF59E0B)
val LevelCritical = Color(0xFFEF4444)

val StateWorking = Color(0xFF22C55E)
val StateListening = Color(0xFF3B82F6)
val StateIdle = Color(0x999A9DA6)
val StateOff = Color(0x4D9A9DA6)

val StepThinking = Color(0xFFA855F7)
val StepTool = Color(0xFF3B82F6)
val StepText = Color(0xFF22C55E)

val HeatAmber = Color(0xFFF2A93B)
val CoraAccent = Color(0xFF0A84FF)

private val DarkColors = darkColorScheme(
    primary = CoraAccent,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF132C47),
    onPrimaryContainer = Color(0xFF8CC5FF),
    secondary = Color(0xFF94A3B8),
    onSecondary = Color(0xFF0F172A),
    secondaryContainer = Color(0xFF132C47),
    onSecondaryContainer = Color(0xFF8CC5FF),
    background = Color(0xFF141416),
    surface = Color(0xFF1B1C1F),
    surfaceContainer = Color(0xFF1B1C1F),
    surfaceContainerLow = Color(0xFF141416),
    surfaceContainerHigh = Color(0xFF25262B),
    surfaceVariant = Color(0xFF25262B),
    onBackground = Color(0xFFF3F3F5),
    onSurface = Color(0xFFF3F3F5),
    onSurfaceVariant = Color(0xFF9A9DA6),
    outline = Color(0xFF3A3C44),
    outlineVariant = Color(0xFF2A2C33),
    error = LevelCritical,
)

private val LightColors = lightColorScheme(
    primary = CoraAccent,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE5F1FF),
    onPrimaryContainer = Color(0xFF004A99),
    secondary = Color(0xFF475569),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE5F1FF),
    onSecondaryContainer = Color(0xFF0055B3),
    background = Color(0xFFF6F6F7),
    surface = Color(0xFFFFFFFF),
    surfaceContainer = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF6F6F7),
    surfaceContainerHigh = Color(0xFFECECEF),
    surfaceVariant = Color(0xFFECECEF),
    onBackground = Color(0xFF151517),
    onSurface = Color(0xFF151517),
    onSurfaceVariant = Color(0xFF666870),
    outline = Color(0xFFD0D3DA),
    outlineVariant = Color(0xFFE4E6EB),
    error = LevelCritical,
)

fun parseAgentColor(hex: String): Color = runCatching {
    val clean = hex.removePrefix("#")
    val full = if (clean.length == 3) clean.map { "$it$it" }.joinToString("") else clean
    Color(android.graphics.Color.parseColor("#$full"))
}.getOrDefault(HeatAmber)

@Composable
fun CoraTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        content = content,
    )
}
