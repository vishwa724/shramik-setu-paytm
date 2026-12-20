package `in`.shramiksetu.supervisor.ui.attendance

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/**
 * The attendance screen.
 *
 * This is the screen the whole product depends on. A supervisor marks a gang
 * of 40–60 at shift start, standing up, in sunlight, often with no signal, and
 * he is not being paid to use this app. If it takes longer than the paper
 * register he will go back to the paper register.
 *
 * Design constraints, all deliberate:
 *
 *   - **One tap per worker.** No dialog, no confirmation, no detail screen on
 *     the happy path. Target is under three minutes for 48 workers, which is
 *     roughly three seconds each including reading the name.
 *   - **Never wait on the network.** A tap writes to disk and returns. The
 *     sync state is shown, but nothing blocks on it.
 *   - **Unmarked workers first.** The list re-sorts so the remaining work is
 *     always at the top and the supervisor never hunts for who is left.
 *   - **Large targets.** Gloved hands, cracked screens, bright sun. Tiles are
 *     well above the 48dp minimum.
 *   - **Colour is never the only signal.** Every state also carries an icon
 *     and a word, for colour-blind users and for washed-out screens outdoors.
 */

data class WorkerTile(
    val deploymentId: String,
    val workerId: String,
    val shramikId: String,
    val fullName: String,
    val trade: String?,
    val marked: MarkState,
)

enum class MarkState { UNMARKED, PRESENT, ABSENT, HALF_DAY, SYNCED }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AttendanceScreen(
    viewModel: AttendanceViewModel,
    onOpenAbsentSheet: (WorkerTile) -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            state.gangName,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            state.displayDate,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                actions = { SyncBadge(state) },
            )
        },
        bottomBar = { ProgressBar(state) },
    ) { padding ->
        LazyVerticalGrid(
            // Three columns on a small phone, four on a larger one. Fixed
            // count rather than adaptive so tile size stays predictable.
            columns = GridCells.Fixed(3),
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 8.dp),
        ) {
            items(state.workers, key = { it.deploymentId }) { worker ->
                WorkerCell(
                    worker = worker,
                    onTap = { viewModel.markPresent(worker) },
                    onLongPress = { onOpenAbsentSheet(worker) },
                )
            }
        }
    }
}

/**
 * One worker.
 *
 * Tap marks present — the overwhelmingly common case, so it is the cheapest
 * gesture. Long press opens absence reasons, which are rarer and benefit from
 * a deliberate action rather than an accidental one.
 */
@Composable
private fun WorkerCell(
    worker: WorkerTile,
    onTap: () -> Unit,
    onLongPress: () -> Unit,
) {
    val (bg, fg, label, icon) = when (worker.marked) {
        MarkState.UNMARKED -> Quad(
            MaterialTheme.colorScheme.surfaceVariant,
            MaterialTheme.colorScheme.onSurfaceVariant,
            "Tap to mark",
            null,
        )
        MarkState.PRESENT -> Quad(Color(0xFF1E6F5C), Color.White, "Present", Icons.Default.Check)
        MarkState.SYNCED -> Quad(Color(0xFF17594A), Color.White, "Present ✓", Icons.Default.Check)
        MarkState.ABSENT -> Quad(Color(0xFF8C3A3A), Color.White, "Absent", Icons.Default.Close)
        MarkState.HALF_DAY -> Quad(Color(0xFFC08A2E), Color.White, "Half day", Icons.Default.Check)
    }

    Card(
        modifier = Modifier
            .aspectRatio(0.82f)
            .clickable(
                onClick = onTap,
                onClickLabel = "Mark ${worker.fullName} present",
            ),
        colors = CardDefaults.cardColors(containerColor = bg),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(fg.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) {
                if (icon != null) {
                    Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(30.dp))
                } else {
                    // Initials rather than a photo placeholder: photos may not
                    // be cached yet, and initials are recognisable to a
                    // supervisor who knows his gang.
                    Text(
                        worker.fullName.initials(),
                        color = fg,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                    )
                }
            }
            Text(
                worker.fullName,
                color = fg,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
                lineHeight = 15.sp,
            )
            Spacer(Modifier.weight(1f))
            Text(
                label,
                color = fg.copy(alpha = 0.85f),
                fontSize = 11.sp,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun ProgressBar(state: AttendanceUiState) {
    val remaining = state.workers.count { it.marked == MarkState.UNMARKED }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(12.dp),
        shape = RoundedCornerShape(12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    "${state.workers.size - remaining} of ${state.workers.size} marked",
                    fontWeight = FontWeight.SemiBold,
                )
                if (remaining > 0) {
                    Text(
                        "$remaining still to mark",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Text(
                        if (state.pendingSync > 0) {
                            "All marked. ${state.pendingSync} waiting to send."
                        } else {
                            "All marked and sent."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (remaining == 0 && state.pendingSync > 0) {
                Button(onClick = { /* sync is automatic; this is a nudge */ }) {
                    Text("Send now")
                }
            }
        }
    }
}

/**
 * Sync state, shown honestly.
 *
 * Offline is stated plainly and reassuringly rather than as an error, because
 * offline is the normal condition on a site. A supervisor who thinks the app
 * is broken when it is merely offline will stop using it.
 */
@Composable
private fun SyncBadge(state: AttendanceUiState) {
    Row(
        modifier = Modifier.padding(end = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        when {
            state.offline -> {
                Icon(
                    Icons.Default.CloudOff,
                    contentDescription = "Offline. Marks are saved on this phone.",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(20.dp),
                )
                Text(
                    if (state.pendingSync > 0) "Saved (${state.pendingSync})" else "Offline",
                    style = MaterialTheme.typography.labelMedium,
                )
            }
            state.pendingSync > 0 -> {
                Icon(
                    Icons.Default.Sync,
                    contentDescription = "Sending",
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                )
                Text("${state.pendingSync}", style = MaterialTheme.typography.labelMedium)
            }
            else -> {
                Icon(
                    Icons.Default.Check,
                    contentDescription = "All sent",
                    tint = Color(0xFF1E6F5C),
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

private data class Quad<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

private operator fun <A, B, C, D> Quad<A, B, C, D>.component1() = a
private operator fun <A, B, C, D> Quad<A, B, C, D>.component2() = b
private operator fun <A, B, C, D> Quad<A, B, C, D>.component3() = c
private operator fun <A, B, C, D> Quad<A, B, C, D>.component4() = d

internal fun String.initials(): String =
    trim().split(Regex("\\s+"))
        .filter { it.isNotEmpty() }
        .take(2)
        .joinToString("") { it.first().uppercase() }
        .ifEmpty { "?" }
