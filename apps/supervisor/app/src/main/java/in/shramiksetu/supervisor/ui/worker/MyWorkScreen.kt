package `in`.shramiksetu.supervisor.ui.worker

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
 * What a worker has earned, and what he is still owed.
 *
 * This screen exists to answer one question a worker actually asks — "how much
 * have I got coming?" — and to answer it from the same ledger the compliance
 * register is generated from. A worker and an inspector looking at the same
 * period see the same number, because there is only one number.
 *
 * Deliberately NOT a wallet. The platform never holds funds, so nothing here
 * offers to pay, withdraw or transfer. Showing a balance the app cannot settle
 * would be a promise the product is not allowed to make.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MyWorkScreen(
    viewModel: MyWorkViewModel,
    onSignOut: () -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(state.workerName.ifBlank { "My work" }) },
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

            state.periods.isEmpty() -> Column(
                Modifier.fillMaxSize().padding(padding).padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    "No wages recorded yet.",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "Days appear here once your supervisor marks you present.",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            else -> LazyColumn(
                Modifier.fillMaxSize().padding(padding),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(state.periods, key = { it.period }) { p ->
                    PeriodCard(p)
                }
            }
        }
    }
}

@Composable
private fun PeriodCard(p: PeriodSummary) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Text(p.periodLabel, style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(10.dp))

            // The headline figure, and the only one most workers will read.
            Text(
                p.netPayableDisplay,
                style = MaterialTheme.typography.headlineMedium,
                modifier = Modifier.semantics {
                    contentDescription = "Amount still owed for ${p.periodLabel}: ${p.netPayableDisplay}"
                },
            )
            Text("still owed", style = MaterialTheme.typography.bodyMedium)

            Spacer(Modifier.height(12.dp))
            Divider()
            Spacer(Modifier.height(12.dp))

            // The working. A worker who disputes the total can see which part
            // he is disputing, which is the difference between a number and an
            // account he can argue with.
            AmountRow("Earned", p.grossDisplay)
            if (p.hasDeductions) AmountRow("Deductions", "− ${p.deductionsDisplay}")
            if (p.hasAdvance) AmountRow("Advance outstanding", "− ${p.advanceDisplay}")
            if (p.hasSettled) AmountRow("Already paid", "− ${p.settledDisplay}")
        }
    }
}

@Composable
private fun AmountRow(label: String, amount: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium)
        Text(amount, style = MaterialTheme.typography.bodyMedium)
    }
}
