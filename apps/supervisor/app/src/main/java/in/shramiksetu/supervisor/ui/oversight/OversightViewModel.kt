package `in`.shramiksetu.supervisor.ui.oversight

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.ContractorScore
import `in`.shramiksetu.supervisor.data.remote.InsightsApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter

data class ContractorRow(
    val contractorId: String,
    val name: String,
    val scoreDisplay: String,
    val captureDisplay: String,
    val activeWorkers: Int,
    val unreviewedFlags: Int,
    val minWageBreaches: Int,
    val workersWithoutInduction: Int,
    val licenceWarning: String?,
)

data class OversightState(
    val loading: Boolean = true,
    val periodLabel: String = "",
    val contractors: List<ContractorRow> = emptyList(),
    val error: String? = null,
)

/**
 * The contractor scorecard, over a trailing window.
 *
 * Worst score first. A ranked list is the whole product for a principal
 * employer — "am I exposed?" is not a useful question, "which contractor is
 * the problem?" is.
 */
class OversightViewModel(
    private val api: InsightsApi,
    private val today: LocalDate = LocalDate.now(),
    private val windowDays: Long = 42,
) : ViewModel() {

    private val _state = MutableStateFlow(OversightState())
    val state: StateFlow<OversightState> = _state.asStateFlow()

    private val from = today.minusDays(windowDays)

    init { reload() }

    fun reload() {
        _state.value = _state.value.copy(loading = true, error = null)
        viewModelScope.launch {
            try {
                val rows = api.contractorScores(from.format(ISO), today.format(ISO))
                _state.value = OversightState(
                    loading = false,
                    periodLabel = "${from.format(HUMAN)} – ${today.format(HUMAN)}",
                    // The server already orders by score, but the phone should
                    // not depend on that for something this load-bearing.
                    contractors = rows.sortedBy { it.score ?: Double.MAX_VALUE }.map(::toRow),
                )
            } catch (e: ApiError.Offline) {
                _state.value = _state.value.copy(
                    loading = false,
                    error = "No internet. This screen needs signal.",
                )
            } catch (e: Exception) {
                _state.value = _state.value.copy(
                    loading = false,
                    error = "Could not load compliance figures right now.",
                )
            }
        }
    }

    private fun toRow(c: ContractorScore) = ContractorRow(
        contractorId = c.contractorId,
        name = c.contractorName,
        scoreDisplay = c.score?.let { fmt1(it) } ?: "—",
        captureDisplay = c.captureRate?.let { "${fmt1(it)}%" } ?: "—",
        activeWorkers = c.activeWorkers,
        unreviewedFlags = c.unreviewedFlags,
        minWageBreaches = c.minWageBreaches,
        workersWithoutInduction = c.workersWithoutInduction,
        licenceWarning = licenceWarning(c.licenceExpiry),
    )

    /**
     * A licence that expires soon is a problem the employer can still fix; one
     * that has expired is a problem they already have. Both are worth saying
     * before an inspector says it for them.
     */
    private fun licenceWarning(expiry: String?): String? {
        val date = runCatching { LocalDate.parse(expiry) }.getOrNull() ?: return null
        val days = java.time.temporal.ChronoUnit.DAYS.between(today, date)
        return when {
            days < 0 -> "Labour licence expired ${-days} day(s) ago"
            days <= 60 -> "Labour licence expires in $days day(s)"
            else -> null
        }
    }

    companion object {
        private val ISO: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd")
        private val HUMAN: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM")

        /** One decimal place, without pulling in locale-dependent formatting. */
        fun fmt1(v: Double): String {
            val scaled = Math.round(v * 10.0)
            return "${scaled / 10}.${Math.abs(scaled % 10)}"
        }
    }
}
