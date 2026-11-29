package io.mozia.examples.tasks

import io.mozia.sdk.MoziaError

/** A short, readable description of an error: Core's code and status, or the SDK's code. */
fun describeError(error: Throwable): String = when (error) {
    is MoziaError -> {
        val fields = error.errors?.values?.flatten()?.joinToString(" ").orEmpty()
        val status = if (error.status > 0) " (${error.status})" else ""
        // The Android SDK does not derive a code from the HTTP status, so fall back to one.
        val code = error.code ?: when (error.status) {
            401 -> MoziaError.UNAUTHENTICATED
            403 -> MoziaError.FORBIDDEN
            404 -> MoziaError.NOT_FOUND
            422 -> MoziaError.VALIDATION_ERROR
            429 -> MoziaError.RATE_LIMIT
            else -> "ERROR"
        }
        // RATE_LIMIT (429) carries Retry-After; the SDK never retries on its own.
        val wait = error.retryAfter?.let { " Try again in $it s." }.orEmpty()
        // INVALID_RESPONSE is the SDK failing to decode a 2xx: mozia-android 1.0.0 cannot read a
        // list-shaped `data` (Core sends one when a record's keys are exactly 0..n-1), which the
        // Tasks schema never produces.
        // TODO(mozia-android 1.0.1): 1.0.1 decodes a list `data` as an index-keyed map.
        "$code$status: ${fields.ifEmpty { error.message.orEmpty() }}$wait"
    }
    else -> "UNEXPECTED: ${error.message ?: error.javaClass.simpleName}"
}

fun isUnauthenticated(error: Throwable): Boolean =
    error is MoziaError && (error.status == 401 || error.code == MoziaError.UNAUTHENTICATED)

fun isNotFound(error: Throwable): Boolean =
    error is MoziaError && (error.status == 404 || error.code == MoziaError.NOT_FOUND)

/**
 * The title to store, or null when there is none. Mozia Core 1.1 rejects a MISSING required
 * field with 422 but stores an empty string as null, so the app checks the title itself.
 */
fun validTitle(raw: String): String? = raw.trim().takeIf { it.isNotEmpty() }
