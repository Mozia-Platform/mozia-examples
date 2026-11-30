package io.mozia.examples.tasks

import io.mozia.sdk.MoziaError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ErrorsTest {
    @Test fun coreErrorShowsCodeStatusAndFieldMessages() {
        val e = MoziaError("Validation failed.", 422, "VALIDATION_ERROR", mapOf("data.title" to listOf("The title field is required.")))
        assertEquals("VALIDATION_ERROR (422): The title field is required.", describeError(e))
    }

    @Test fun networkErrorHasNoStatus() {
        val e = MoziaError("Network request failed: refused", 0, MoziaError.NETWORK_ERROR)
        assertEquals("NETWORK_ERROR: Network request failed: refused", describeError(e))
    }

    @Test fun codeIsDerivedFromTheStatusWhenCoreSendsNone() {
        assertEquals("UNAUTHENTICATED (401): Unauthenticated.", describeError(MoziaError("Unauthenticated.", 401)))
        assertEquals("RATE_LIMIT (429): Too many.", describeError(MoziaError("Too many.", 429)))
    }

    @Test fun rateLimitShowsTheWaitFromRetryAfter() {
        val e = MoziaError("Too Many Attempts.", 429, MoziaError.RATE_LIMIT, retryAfter = 30L)
        assertEquals("RATE_LIMIT (429): Too Many Attempts. Try again in 30 s.", describeError(e))
    }

    @Test fun notFoundIsRecognisedByStatusOrCode() {
        assertTrue(isNotFound(MoziaError("x", 404)))
        assertTrue(isNotFound(MoziaError("x", 0, MoziaError.NOT_FOUND)))
        assertFalse(isNotFound(MoziaError("x", 403, MoziaError.FORBIDDEN)))
    }

    @Test fun unauthenticatedIsRecognisedByStatusOrCode() {
        assertTrue(isUnauthenticated(MoziaError("x", 401)))
        assertTrue(isUnauthenticated(MoziaError("x", 400, MoziaError.UNAUTHENTICATED)))
        assertFalse(isUnauthenticated(MoziaError("x", 404, MoziaError.NOT_FOUND)))
        assertFalse(isUnauthenticated(IllegalStateException("x")))
    }

    @Test fun titlesAreTrimmedAndBlankTitlesRefused() {
        assertEquals("Buy milk", validTitle("  Buy milk "))
        assertNull(validTitle(""))
        assertNull(validTitle("   "))
    }
}
