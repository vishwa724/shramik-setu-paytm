package `in`.shramiksetu.supervisor.ui.login

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/**
 * Sign in.
 *
 * Mobile number, then a code. No password — see ADR 0004: on a shared site
 * handset a password is shared within a week, and then the audit trail lies
 * about who marked attendance.
 *
 * The voice option is prominent rather than hidden. For a supervisor who
 * cannot read an SMS it is the only channel that works, and burying it behind
 * "having trouble?" makes it invisible to exactly the people who need it.
 */
@Composable
fun MobileEntryScreen(viewModel: LoginViewModel) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            "Shramik Setu",
            style = MaterialTheme.typography.headlineMedium,
            color = MaterialTheme.colorScheme.primary,
        )
        Text(
            "Supervisor",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Spacer(Modifier.height(40.dp))

        Text("Your mobile number", style = MaterialTheme.typography.labelLarge)
        Spacer(Modifier.height(8.dp))

        OutlinedTextField(
            value = state.mobile,
            onValueChange = viewModel::onMobileChanged,
            placeholder = { Text("10 digits") },
            singleLine = true,
            // Large text: this is read in sunlight, sometimes without glasses.
            textStyle = TextStyle(fontSize = 22.sp, letterSpacing = 2.sp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
            isError = state.error != null,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        )

        if (state.error != null) {
            Spacer(Modifier.height(8.dp))
            Text(
                state.error!!,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodyMedium,
            )
        }

        Spacer(Modifier.height(24.dp))

        Button(
            onClick = { viewModel.requestCode(preferVoice = false) },
            enabled = state.mobile.length == 10 && !state.busy,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp),
        ) {
            if (state.busy) {
                CircularProgressIndicator(modifier = Modifier.height(20.dp), strokeWidth = 2.dp)
            } else {
                Text("Send code by SMS", fontSize = 16.sp)
            }
        }

        Spacer(Modifier.height(12.dp))

        // Equal weight, not a hidden fallback.
        TextButton(
            onClick = { viewModel.requestCode(preferVoice = true) },
            enabled = state.mobile.length == 10 && !state.busy,
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp),
        ) {
            Text("Call me instead and read it out", fontSize = 15.sp)
        }
    }
}

@Composable
fun CodeEntryScreen(viewModel: LoginViewModel, onBack: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text("Enter the code", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(8.dp))

        Text(
            when {
                state.channel == "VOICE" && state.usedFallback ->
                    "We could not send an SMS, so we are calling ${state.mobile} instead."
                state.channel == "VOICE" -> "We are calling ${state.mobile} and will read out the code."
                state.usedFallback -> "The call did not connect, so we sent an SMS to ${state.mobile}."
                else -> "Sent to ${state.mobile}."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Spacer(Modifier.height(32.dp))

        OutlinedTextField(
            value = state.code,
            onValueChange = viewModel::onCodeChanged,
            placeholder = { Text("6 digits") },
            singleLine = true,
            textStyle = TextStyle(
                fontSize = 30.sp,
                letterSpacing = 12.sp,
                textAlign = TextAlign.Center,
            ),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
            isError = state.error != null,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        )

        if (state.devCode != null) {
            Spacer(Modifier.height(8.dp))
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer)) {
                Text(
                    "Development build — code is ${state.devCode}",
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        if (state.error != null) {
            Spacer(Modifier.height(8.dp))
            Text(
                state.error!!,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodyMedium,
            )
        }

        Spacer(Modifier.height(24.dp))

        Button(
            onClick = viewModel::verify,
            enabled = state.code.length == 6 && !state.busy,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp),
        ) {
            if (state.busy) {
                CircularProgressIndicator(modifier = Modifier.height(20.dp), strokeWidth = 2.dp)
            } else {
                Text("Sign in", fontSize = 16.sp)
            }
        }

        Spacer(Modifier.height(8.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onBack, enabled = !state.busy) { Text("Change number") }
            TextButton(
                onClick = { viewModel.requestCode(preferVoice = true) },
                enabled = !state.busy,
            ) {
                Text("Call me instead")
            }
        }
    }
}
