package space.usecora.android

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import org.junit.Assert.assertEquals
import space.usecora.android.boot.BootReceiver
import space.usecora.android.boot.BootReceiverControl
import space.usecora.android.core.SpaceStorage
import android.graphics.Bitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream

@RunWith(AndroidJUnit4::class)
class CoraAndroidUiTest {

    @get:Rule
    val composeRule = createEmptyComposeRule()

    private fun saveScreenshot(name: String) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val baseDir = inst.targetContext.getExternalFilesDir(null) ?: return
        val dir = File(baseDir, "cora-shots")
        dir.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot() ?: return
        FileOutputStream(File(dir, "$name.png")).use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
        bitmap.recycle()
    }

    @Test
    fun fullFiveTabJourneyQuestionsClosePlanAndScreenshots() {
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java).apply {
            putExtra("cora_demo", true)
            putExtra("cora_demo_tab", "AGENTS")
            putExtra("cora_demo_locale", "en")
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("agent_row_ag_buzz").assertIsDisplayed()
            composeRule.onNodeWithTag("agent_row_ag_ada").assertIsDisplayed()
            composeRule.onNodeWithText("Promote Android build to Internal track?").assertIsDisplayed()
            saveScreenshot("01-en-agents")

            // Answer owner question and verify it leaves the list
            composeRule.onNodeWithTag("choice_ch_demo00000001_1").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithTag("question_ch_demo00000001").fetchSemanticsNodes().isEmpty())

            // Subscriptions tab
            composeRule.onNodeWithTag("tab_subscriptions").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Claude Max").assertIsDisplayed()
            saveScreenshot("02-en-subscriptions")

            // Threads tab
            composeRule.onNodeWithTag("tab_threads").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("App Cora").assertIsDisplayed()
            saveScreenshot("03-en-threads")

            // Plans tab: test Cancel then Confirm close plan
            composeRule.onNodeWithTag("tab_plans").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Ship Android companion").assertIsDisplayed()
            saveScreenshot("04-en-plans")

            composeRule.onNodeWithTag("close_plan_pl_demo_1").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("cancel_close_plan").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("close_plan_pl_demo_1").assertIsDisplayed()

            composeRule.onNodeWithTag("close_plan_pl_demo_1").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("confirm_close_plan").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithTag("close_plan_pl_demo_1").fetchSemanticsNodes().isEmpty())
        }
    }

    @Test
    fun italianLocalizationRendersAllFiveTabsAndPlans() {
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java).apply {
            putExtra("cora_demo", true)
            putExtra("cora_demo_tab", "AGENTS")
            putExtra("cora_demo_locale", "it")
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Spazio").assertIsDisplayed()
            composeRule.onNodeWithText("Agenti").assertIsDisplayed()
            composeRule.onNodeWithText("Abbonamenti").assertIsDisplayed()
            composeRule.onNodeWithText("Thread").assertIsDisplayed()
            composeRule.onNodeWithText("Piani").assertIsDisplayed()
            composeRule.onNodeWithText("Domande").assertIsDisplayed()
            saveScreenshot("06-it-agents")

            composeRule.onNodeWithTag("tab_subscriptions").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Claude Max").assertIsDisplayed()
            composeRule.onAllNodesWithText("rimasto", substring = true).onFirst().assertIsDisplayed()
            saveScreenshot("07-it-subscriptions")

            composeRule.onNodeWithTag("tab_plans").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Piani aperti", substring = true).assertIsDisplayed()
            composeRule.onAllNodesWithText("Chiudi piano").onFirst().assertIsDisplayed()
            saveScreenshot("08-it-plans")
        }
    }

    @Test
    fun coldStartNotificationTapRoutesDirectlyToTargetPlan() {
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java).apply {
            putExtra("cora_demo", true)
            putExtra("cora_demo_tab", "AGENTS")
            putExtra("cora_notice_space", "https://notseb.usecora.space")
            putExtra("cora_notice_planId", "pl_demo_2")
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("plans_list").assertIsDisplayed()
            composeRule.onNodeWithText("Play Internal release").assertIsDisplayed()
            saveScreenshot("05-notice-plan")
        }
    }

    @Test
    fun startOnBootToggleUpdatesPreferenceAndBootReceiverComponent() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val receiver = ComponentName(context, BootReceiver::class.java)
        BootReceiverControl.setEnabled(context, SpaceStorage(context), false)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra("cora_demo", true)
            putExtra("cora_demo_tab", "AGENTS")
            putExtra("cora_demo_locale", "en")
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("space_selector").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("start_on_boot_switch").assertIsDisplayed()
            composeRule.onNodeWithTag("start_on_boot_switch").assertIsOff()

            composeRule.onNodeWithTag("start_on_boot_switch").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("start_on_boot_switch").assertIsOn()
            assertEquals(
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                context.packageManager.getComponentEnabledSetting(receiver),
            )
            saveScreenshot("09-en-spaces-start-on-boot")

            composeRule.onNodeWithTag("start_on_boot_switch").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("start_on_boot_switch").assertIsOff()
            assertEquals(
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                context.packageManager.getComponentEnabledSetting(receiver),
            )
        }
    }
}
