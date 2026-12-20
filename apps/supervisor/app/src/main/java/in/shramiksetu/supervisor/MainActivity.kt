package `in`.shramiksetu.supervisor

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import `in`.shramiksetu.supervisor.ui.nav.SupervisorNavHost

private val Navy = Color(0xFF1F3A5F)
private val Green = Color(0xFF1E6F5C)
private val Gold = Color(0xFFC08A2E)

private val LightColours = lightColorScheme(
    primary = Navy,
    secondary = Green,
    tertiary = Gold,
)

private val DarkColours = darkColorScheme(
    primary = Color(0xFF8FB0D6),
    secondary = Color(0xFF7FC4B2),
    tertiary = Gold,
)

@Composable
fun SupervisorTheme(
    darkTheme: Boolean = androidx.compose.foundation.isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColours else LightColours,
        content = content,
    )
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            SupervisorTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    SupervisorNavHost()
                }
            }
        }
    }
}
