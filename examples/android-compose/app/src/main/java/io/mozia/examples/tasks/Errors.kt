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
        "$code$status: ${fields.ifEmpty { error.message.orEmpty() }}"
    }
    else -> "UNEXPECTED: ${error.message ?: error.javaClass.simpleName}"
}

fun isUnauthenticated(error: Throwable): Boolean =
    error is MoziaError && (error.status == 401 || error.code == MoziaError.UNAUTHENTICATED)

/**
 * The title to store, or null when there is none. Mozia Core 1.1 rejects a MISSING required
 * field with 422 but stores an empty string as null, so the app checks the title itself.
 */
fun validTitle(raw: String): String? = raw.trim().takeIf { it.isNotEmpty() }
