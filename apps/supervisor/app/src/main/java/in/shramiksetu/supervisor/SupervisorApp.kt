package `in`.shramiksetu.supervisor

import android.app.Application
import `in`.shramiksetu.supervisor.di.ServiceLocator

class SupervisorApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // A periodic drain, so a device that never gets an explicit nudge
        // still delivers its queue.
        ServiceLocator.scheduler(this).schedulePeriodic()
    }
}
