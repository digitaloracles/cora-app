package space.usecora.android

import android.app.Application
import space.usecora.android.boot.BootReceiverControl
import space.usecora.android.core.SpaceStorage
import space.usecora.android.push.CoraMessagingService

class CoraApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        CoraMessagingService.ensureChannel(this)
        BootReceiverControl.sync(this, SpaceStorage(this))
    }
}
