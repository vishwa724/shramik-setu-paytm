package `in`.shramiksetu.supervisor.ui.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import `in`.shramiksetu.supervisor.data.LoginStep
import `in`.shramiksetu.supervisor.data.RosterRepository
import `in`.shramiksetu.supervisor.data.SessionRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class LoginUiState(
    val mobile: String = "",
    val code: String = "",
    val challengeId: String? = null,
    val channel: String? = null,
    val usedFallback: Boolean = false,
    val devCode: String? = null,
    val busy: Boolean = false,
    val error: String? = null,
    val signedIn: Boolean = false,
)

class LoginViewModel(
    private val session: SessionRepository,
    private val roster: RosterRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(LoginUiState())
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    fun onMobileChanged(value: String) {
        val digits = value.filter(Char::isDigit).take(10)
        _state.update { it.copy(mobile = digits, error = null) }
    }

    fun onCodeChanged(value: String) {
        val digits = value.filter(Char::isDigit).take(6)
        _state.update { it.copy(code = digits, error = null) }
    }

    fun requestCode(preferVoice: Boolean) {
        val mobile = _state.value.mobile
        if (mobile.length != 10) return
        _state.update { it.copy(busy = true, error = null) }

        viewModelScope.launch {
            when (val step = session.requestCode(mobile, preferVoice)) {
                is LoginStep.CodeSent -> _state.update {
                    it.copy(
                        busy = false,
                        challengeId = step.challengeId,
                        channel = step.channel,
                        usedFallback = step.usedFallback,
                        devCode = step.devCode,
                        code = "",
                        error = null,
                    )
                }
                is LoginStep.Failed -> _state.update {
                    it.copy(busy = false, error = step.message)
                }
            }
        }
    }

    fun verify() {
        val s = _state.value
        val challengeId = s.challengeId ?: return
        if (s.code.length != 6) return
        _state.update { it.copy(busy = true, error = null) }

        viewModelScope.launch {
            session.verifyCode(challengeId, s.code)
                .onSuccess {
                    // Pull the roster immediately: the supervisor has signal
                    // now, and may not when the shift starts. A failure here
                    // is not fatal — sign-in still succeeds and the sync
                    // retries later.
                    roster.refresh()
                    _state.update { it.copy(busy = false, signedIn = true) }
                }
                .onFailure { e ->
                    _state.update {
                        it.copy(busy = false, error = e.message ?: "Could not sign in")
                    }
                }
        }
    }

    fun backToMobile() {
        _state.update { it.copy(challengeId = null, code = "", error = null, devCode = null) }
    }
}
