package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.json.JSONObject

class AboutEndpointsTest {
    private val built = "https://feedback.example.test/submit"

    private val testBuilds = listOf("debug", "upgradetest", "benchmark", "benchmarkSeed", "benchmarkTrace")

    @Test fun onlyAReleaseBuildSendsFeedbackToTheEndpointItWasBuiltWith() {
        assertEquals(built, aboutFeedbackEndpoint("release", built, null))
        for (build in testBuilds) assertEquals(build, "", aboutFeedbackEndpoint(build, built, null))
    }

    @Test fun aTestBuildSendsFeedbackOnlyToTheCheckStub() {
        val stub = aboutStub("8123")
        assertEquals("http://127.0.0.1:8123", stub)
        for (build in testBuilds) assertEquals(build, "http://127.0.0.1:8123/feedback", aboutFeedbackEndpoint(build, built, stub))

        assertEquals(built, aboutFeedbackEndpoint("release", built, stub))
    }

    @Test fun refusesAStubThatIsNotALocalPort() {
        for (port in listOf("", "0", "65536", "-1", "80a", "example.test:80")) assertNull(port, aboutStub(port))
    }

    @Test fun theDeviceModelJoinsMakerAndModelAndSkipsBlanks() {
        assertEquals("samsung SM-S911U", aboutDeviceModel("samsung", "SM-S911U"))
        assertEquals("Pixel 9 Pro Fold", aboutDeviceModel(" ", " Pixel 9 Pro Fold "))
        assertEquals("", aboutDeviceModel(null, null))
    }

    @Test fun aScreenOf600DpOrMoreIsATablet() {
        assertEquals(false, isTablet(599))
        assertEquals(true, isTablet(600))
        assertEquals(true, JSONObject(aboutAppInfo(800)).getBoolean("isPad"))
        assertEquals(false, JSONObject(aboutAppInfo(411)).getBoolean("isPad"))
    }

    @Test fun thisVariantFollowsTheRule() {
        if (BuildConfig.BUILD_TYPE != "release") assertEquals("", aboutFeedbackEndpoint(BuildConfig.BUILD_TYPE, BuildConfig.FEEDBACK_ENDPOINT_URL, null))
    }

    @Test fun asksPlayOnlyAfterCoreSaysTheCheckIsDueAndNeverUnderTheStub() {
        var asked = 0
        val play = { asked += 1; JSONObject().put("value", JSONObject().put("updateAvailable", true)) }
        assertNull(aboutPlayAnswer("play-store", due = false, stubbed = false, askPlay = play))
        assertNull(aboutPlayAnswer("sideload", due = true, stubbed = false, askPlay = play))
        assertEquals(0, asked)
        val stubbed = aboutPlayAnswer("play-store", due = true, stubbed = true, askPlay = play)
        assertEquals(0, asked)
        assertEquals(true, stubbed!!.has("error"))
        assertEquals(true, aboutPlayAnswer("unknown", due = true, stubbed = false, askPlay = play)!!.has("value"))
        assertEquals(1, asked)
    }
}
