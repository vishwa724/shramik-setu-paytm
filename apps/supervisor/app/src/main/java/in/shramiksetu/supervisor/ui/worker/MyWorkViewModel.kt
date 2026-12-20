package `in`.shramiksetu.supervisor.ui.worker

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.InsightsApi
import `in`.shramiksetu.supervisor.data.remote.WageBalance
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** One wage period, formatted for reading rather than for arithmetic. */
data class PeriodSummary(
    val period: String,
    val periodLabel: String,
    val netPayableDisplay: String,
    val grossDisplay: String,
    val deductionsDisplay: String,
    val advanceDisplay: String,
    val settledDisplay: String,
    val hasDeductions: Boolean,
    val hasAdvance: Boolean,
    val hasSettled: Boolean,
)

data class MyWorkState(
    val loading: Boolean = true,
    val workerName: String = "",
    val periods: List<PeriodSummary> = emptyList(),
    val error: String? = null,
)

/**
 * The worker's own view of their ledger.
 *
 * Note what this does NOT do: it never computes a wage. Every figure comes
 * from the server, which derives it from ledger entries. Recomputing on the
 * phone would create a second source of truth, and the first time the two
 * disagreed the worker would be told his own app was wrong.
 */
class MyWorkViewModel(
    private val api: InsightsApi,
    private val workerId: String?,
    workerName: String,
) : ViewModel() {

    private val _state = MutableStateFlow(MyWorkState(workerName = workerName))
    val state: StateFlow<MyWorkState> = _state.asStateFlow()

    init { reload() }

    fun reload() {
        val id = workerId
        if (id.isNullOrBlank()) {
            // A staff login with no worker record behind it. Not an error —
            // just nothing of this kind to show.
            _state.value = _state.value.copy(
                loading = false,
                error = "This account is not linked to a worker record.",
            )
            return
        }

        _state.value = _state.value.copy(loading = true, error = null)
        viewModelScope.launch {
            try {
                val balances = api.wageBalance(id)
                _state.value = _state.value.copy(
                    loading = false,
                    periods = balances.sortedByDescending { it.wagePeriod }.map(::toSummary),
                    error = null,
                )
            } catch (e: ApiError.Offline) {
                _state.value = _state.value.copy(
                    loading = false,
                    error = "No internet. Your wages are safe — this screen just needs signal to show them.",
                )
            } catch (e: Exception) {
                _state.value = _state.value.copy(
                    loading = false,
                    error = "Could not load your wages right now.",
                )
            }
        }
    }

    private fun toSummary(b: WageBalance) = PeriodSummary(
        period = b.wagePeriod,
        periodLabel = monthLabel(b.wagePeriod),
        netPayableDisplay = b.netPayableDisplay,
        grossDisplay = rupees(b.grossEarnedPaise),
        deductionsDisplay = rupees(b.deductionsPaise),
        advanceDisplay = rupees(b.advanceOutstandingPaise),
        settledDisplay = rupees(b.settledPaise),
        hasDeductions = b.deductionsPaise > 0,
        hasAdvance = b.advanceOutstandingPaise > 0,
        hasSettled = b.settledPaise > 0,
    )

    companion object {
        private val MONTHS = listOf(
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December",
        )

        /** "2026-07" becomes "July 2026". Falls back to the raw value. */
        fun monthLabel(period: String): String {
            val parts = period.split("-")
            val month = parts.getOrNull(1)?.toIntOrNull() ?: return period
            val name = MONTHS.getOrNull(month - 1) ?: return period
            return "$name ${parts[0]}"
        }

        /**
         * Paise to rupees, with Indian digit grouping.
         *
         * Money is integer paise everywhere in this system and is formatted
         * only at the edge. Doing arithmetic in rupees is how rounding errors
         * get into somebody's wages.
         */
        fun rupees(paise: Long): String {
            val whole = paise / 100
            val fraction = (paise % 100).toInt()
            return "₹${group(whole)}.${fraction.toString().padStart(2, '0')}"
        }

        /** Indian grouping: last three digits, then pairs. 1234567 → 12,34,567 */
        private fun group(value: Long): String {
            val s = value.toString()
            if (s.length <= 3) return s
            val head = s.dropLast(3)
            val tail = s.takeLast(3)
            val grouped = StringBuilder()
            var i = head.length
            while (i > 0) {
                val start = maxOf(0, i - 2)
                if (grouped.isNotEmpty()) grouped.insert(0, ",")
                grouped.insert(0, head.substring(start, i))
                i = start
            }
            return "$grouped,$tail"
        }
    }
}
