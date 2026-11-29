package io.mozia.examples.tasks

import io.mozia.sdk.MoziaRecord

/**
 * The record's fields, never null.
 *
 * Core 1.1.2 may answer a write with a receipt (`readable: false`, no `data`) when the caller
 * may not read the written record. mozia-android 1.0.0 decodes it with Gson, which leaves the
 * non-null `data` property null, so the first read of it throws a NullPointerException. The
 * app catches that here, once, instead of crashing wherever a task is shown.
 */
// TODO(mozia-android 1.0.1): read `data` directly; 1.0.1 decodes a missing `data` as an empty
// map and a list-shaped `data` as an index-keyed one. 1.1.0 adds `readable` for receipts.
fun MoziaRecord.fieldsOrEmpty(): Map<String, Any?> =
    try {
        data.toMap()
    } catch (_: NullPointerException) {
        emptyMap()
    }

/** A task read from Core. Fields the caller cannot see are shown as empty. */
fun MoziaRecord.toTask(): Task {
    val fields = fieldsOrEmpty()
    return Task(
        id = id,
        title = fields["title"] as? String ?: "",
        done = fields["done"] as? Boolean ?: false,
    )
}

/**
 * The task after a write that sent [sent]. A receipt carries no fields and a readable answer
 * may hide some, so a field missing from Core's answer keeps the value the app sent.
 */
fun MoziaRecord.toTask(sent: Task): Task {
    val fields = fieldsOrEmpty()
    return Task(
        id = id,
        title = fields["title"] as? String ?: sent.title,
        done = fields["done"] as? Boolean ?: sent.done,
    )
}
