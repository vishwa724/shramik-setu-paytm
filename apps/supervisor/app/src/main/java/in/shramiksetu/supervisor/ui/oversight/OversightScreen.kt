package `in`.shramiksetu.supervisor.ui.oversight

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Divider
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/**
 * How a contractor is actually performing, on the measures that matter.
 *
 * The same screen serves a contractor looking at himself and an employer
 * looking at his vendors — the server scopes the rows to whatever the caller
 * is entitled to see, so the UI does not need to know which of the two it is
 * talking to.
 *
 * Every figure here is built from evidence a contractor cannot self-report:
 * attendance capture rate, wage breaches the database refused, anomaly flags
 * nobody has reviewed. That is the point — a self-reported compliance score is
 * worth nothing.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OversightScreen(
    viewModel: OversightViewModel,
    onSignOut: () -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Compliance") },
                actions = { TextButton(onClick = onSignOut) { Text("Sign out") } },
            )
        },
    ) { padding ->
        when {
            state.loading -> Column(
                Modifier.fillMaxSize().padding(padding),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) { CircularProgressIndicator() }

            state.error != null -> Column(
                Modifier.fillMaxSize().padding(padding).padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(state.error!!, style = MaterialTheme.typography.bodyLarge)
                Spacer(Modifier.height(12.dp))
                TextButton(onClick = viewModel::reload) { Text("Try again") }
            }

            state.contractors.isEmpty() -> Column(
                Modifier.fillMaxSize().padding(padding).padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) { Text("Nothing to show for this period.") }

            else -> LazyColumn(
                Modifier.fillMaxSize().padding(padding),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item {
                    Text(
                        state.periodLabel,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(bottom = 4.dp),
                    )
                }
                items(state.contractors, key = { it.contractorId }) { c -> ScoreCard(c) }
            }
        }
    }
}

@Composable
private fun ScoreCard(c: ContractorRow) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Text(c.name, style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Bottom,
            ) {
                Column {
                    Text(
                        c.scoreDisplay,
                        style = MaterialTheme.typography.headlineMedium,
                        modifier = Modifier.semantics {
                            contentDescription = "${c.name} compliance score ${c.scoreDisplay} out of 100"
                        },
                    )
                    Text("compliance score", style = MaterialTheme.typography.bodySmall)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(c.captureDisplay, style = MaterialTheme.typography.titleLarge)
                    Text("attendance captured", style = MaterialTheme.typography.bodySmall)
                }
            }

            Spacer(Modifier.height(12.dp))
            Divider()
            Spacer(Modifier.height(12.dp))

            StatRow("Workers on site", c.activeWorkers.toString())
            StatRow("Flags awaiting review", c.unreviewedFlags.toString())
            StatRow("Workers without induction", c.workersWithoutInduction.toString())

            // A wage below the notified floor is the heaviest penalty in the
            // score by an order of magnitude, so it is called out rather than
            // left as a zero among other zeroes.
            if (c.minWageBreaches > 0) {
                Spacer(Modifier.height(8.dp))
                Text(
                    "${c.minWageBreaches} wage(s) below the statutory minimum",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            if (c.licenceWarning != null) {
                Spacer(Modifier.height(8.dp))
                Text(
                    c.licenceWarning,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

@Composable
private fun StatRow(label: String, value: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}
